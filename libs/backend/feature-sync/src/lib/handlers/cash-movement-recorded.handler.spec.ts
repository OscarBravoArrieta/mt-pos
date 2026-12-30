import { newId } from '@mt-pos/shared-domain';
import type { SyncEvent } from '@mt-pos/shared-contracts';
import { RejectEventError, type TxClient } from '../event-handler';
import { CashMovementRecordedHandler } from './cash-movement-recorded.handler';

const USER = newId();
const SHIFT = newId();
const RECEIVED = new Date('2026-12-30T16:00:00.000Z');

function recorded(patch: object = {}): SyncEvent {
  const movementId = newId();
  return {
    eventId: newId(),
    terminalId: newId(),
    localSeq: 1,
    eventType: 'CashMovementRecorded',
    aggregateType: 'CashMovement',
    aggregateId: movementId,
    payload: {
      movementId,
      shiftId: SHIFT,
      userId: USER,
      type: 'CASH_OUT',
      amount: '12000.50',
      reason: 'EXPENSE',
      note: 'Bolsas',
      ...patch,
    },
    protocolVersion: 1,
    occurredAt: '2026-12-30T15:00:00.000Z',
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
  await new CashMovementRecordedHandler().apply(tx, event, RECEIVED);
  return created;
}

describe('CashMovementRecordedHandler', () => {
  it('guarda la salida en su turno y su terminal, con el motivo y la nota', async () => {
    const event = recorded();
    expect(await apply(event)).toEqual([
      {
        id: event.aggregateId,
        shiftId: SHIFT,
        terminalId: event.terminalId,
        type: 'CASH_OUT',
        amount: '12000.50',
        reason: 'EXPENSE: Bolsas',
        userId: USER,
        occurredAt: new Date(event.occurredAt),
        receivedAt: RECEIVED,
      },
    ]);
  });

  it('acepta una entrada sin nota, un motivo nuevo y el turno vacío', async () => {
    const [row] = await apply(
      recorded({
        type: 'CASH_IN',
        reason: 'BANK_WITHDRAWAL',
        note: null,
        shiftId: null,
      }),
    );
    expect(row).toMatchObject({
      type: 'CASH_IN',
      reason: 'BANK_WITHDRAWAL',
      shiftId: null,
    });
  });

  it.each([
    { movementId: newId() },
    { shiftId: undefined },
    { userId: 'ana' },
    { type: 'DRAWER_OPEN_NO_SALE' },
    { amount: '0.00' },
    { amount: '-1' },
    { amount: '1.234' },
    { amount: 5 },
    { reason: 'gasto' },
    { note: ' ' },
  ])('rechaza %o', async (patch) => {
    await expect(apply(recorded(patch))).rejects.toBeInstanceOf(
      RejectEventError,
    );
  });
});
