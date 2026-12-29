import { newId } from '@mt-pos/shared-domain';
import type { SyncEvent } from '@mt-pos/shared-contracts';
import { RejectEventError, type TxClient } from '../event-handler';
import { DrawerOpenedHandler } from './drawer-opened.handler';

const USER = newId();

function drawerOpened(patch: object = {}): SyncEvent {
  const openingId = newId();
  return {
    eventId: newId(),
    terminalId: newId(),
    localSeq: 1,
    eventType: 'DrawerOpened',
    aggregateType: 'CashMovement',
    aggregateId: openingId,
    payload: {
      openingId,
      userId: USER,
      shiftId: null,
      reason: 'GIVE_CHANGE',
      note: null,
      ...patch,
    },
    protocolVersion: 1,
    occurredAt: '2026-12-28T15:00:00.000Z',
  };
}

async function apply(event: SyncEvent) {
  const created: Record<string, unknown>[] = [];
  const tx = {
    cashMovement: {
      create: async ({ data }: { data: Record<string, unknown> }) =>
        void created.push(data),
    },
  } as unknown as TxClient;
  const receivedAt = new Date('2026-12-28T16:00:00.000Z');
  await new DrawerOpenedHandler().apply(tx, event, receivedAt);
  return created;
}

describe('DrawerOpenedHandler', () => {
  it('guarda un movimiento sin turno, de monto 0 y con su terminal', async () => {
    const event = drawerOpened();
    expect(await apply(event)).toEqual([
      {
        id: event.aggregateId,
        shiftId: null,
        terminalId: event.terminalId,
        type: 'DRAWER_OPEN_NO_SALE',
        amount: '0',
        reason: 'GIVE_CHANGE',
        userId: USER,
        occurredAt: new Date(event.occurredAt),
        receivedAt: new Date('2026-12-28T16:00:00.000Z'),
      },
    ]);
  });

  it('une la nota al motivo, y guarda uno que todavía no conoce', async () => {
    const [other] = await apply(
      drawerOpened({ reason: 'OTHER', note: 'Moneda atascada' }),
    );
    expect(other['reason']).toBe('OTHER: Moneda atascada');
    const [future] = await apply(drawerOpened({ reason: 'BANK_DEPOSIT' }));
    expect(future['reason']).toBe('BANK_DEPOSIT');
  });

  it.each([
    ['otro openingId que el agregado', { openingId: newId() }],
    ['usuario inválido', { userId: 'ana' }],
    ['turno inválido', { shiftId: 'x' }],
    ['motivo en texto libre', { reason: 'dar cambio' }],
    ['OTHER sin nota', { reason: 'OTHER' }],
    ['nota larga', { note: 'x'.repeat(201) }],
    ['nota que no es texto', { note: 7 }],
  ])('rechaza %s', async (_name, patch) => {
    await expect(apply(drawerOpened(patch))).rejects.toBeInstanceOf(
      RejectEventError,
    );
  });
});
