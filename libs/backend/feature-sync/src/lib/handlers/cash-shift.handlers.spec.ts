import type { SyncEvent } from '@mt-pos/shared-contracts';
import { newId } from '@mt-pos/shared-domain';
import {
  MissingDependencyError,
  RejectEventError,
  type SyncEventHandler,
  type TxClient,
} from '../event-handler';
import { ShiftClosedHandler, ShiftOpenedHandler } from './cash-shift.handlers';

const USER = newId();
const RECEIVED = new Date('2026-12-29T16:00:00.000Z');

function event(eventType: string, payload: object): SyncEvent {
  const shiftId = newId();
  return {
    eventId: newId(),
    terminalId: newId(),
    localSeq: 1,
    eventType,
    aggregateType: 'CashShift',
    aggregateId: shiftId,
    payload: { shiftId, ...payload },
    protocolVersion: 1,
    occurredAt: '2026-12-29T15:00:00.000Z',
  };
}
const count = (patch: object = {}) => ({
  id: newId(),
  paymentMethodId: newId(),
  expected: '100.00',
  counted: '90.00',
  difference: '-10.00',
  denominations: { '50': 1, '20': 2 },
  ...patch,
});
const opened = (patch: object = {}) =>
  event('ShiftOpened', { openedBy: USER, openingCash: '100000.00', ...patch });
const closed = (patch: object = {}) =>
  event('ShiftClosed', {
    closedBy: USER,
    notes: null,
    counts: [count()],
    ...patch,
  });

async function apply(handler: SyncEventHandler, e: SyncEvent, open = 1) {
  const calls: { op: string; args: Record<string, unknown> }[] = [];
  const spy = (op: string, result: unknown) => async (args: never) => {
    calls.push({ op, args });
    return result;
  };
  await handler.apply(
    {
      cashShift: {
        create: spy('create', {}),
        updateMany: spy('close', { count: open }),
        count: spy('exists', open),
      },
      cashShiftCount: { createMany: spy('counts', {}) },
    } as unknown as TxClient,
    e,
    RECEIVED,
  );
  return calls;
}

describe('ShiftOpenedHandler', () => {
  it('crea el turno abierto en su terminal, con la hora de la caja', async () => {
    const e = opened();
    expect(await apply(new ShiftOpenedHandler(), e)).toEqual([
      {
        op: 'create',
        args: {
          data: {
            id: e.aggregateId,
            terminalId: e.terminalId,
            status: 'OPEN',
            openedBy: USER,
            openedAt: new Date(e.occurredAt),
            openingCash: '100000.00',
            receivedAt: RECEIVED,
          },
        },
      },
    ]);
  });

  it.each([
    ['otro turno que el agregado', { shiftId: newId() }],
    ['usuario inválido', { openedBy: 'ana' }],
    ['base negativa', { openingCash: '-1' }],
    ['base que no es texto', { openingCash: 5 }],
  ])('rechaza %s', async (_name, patch) => {
    await expect(
      apply(new ShiftOpenedHandler(), opened(patch)),
    ).rejects.toBeInstanceOf(RejectEventError);
  });
});

describe('ShiftClosedHandler', () => {
  it('guarda los conteos antes de cerrar: sin turno, falla la llave foránea', async () => {
    const e = closed();
    const calls = await apply(new ShiftClosedHandler(), e);
    expect(calls.map((c) => c.op)).toEqual(['counts', 'close']);
    expect(calls[1]?.args).toEqual({
      where: { id: e.aggregateId, terminalId: e.terminalId, status: 'OPEN' },
      data: {
        status: 'CLOSED',
        closedBy: USER,
        closedAt: new Date(e.occurredAt),
        notes: null,
      },
    });
  });

  it('sin medios de pago cierra sin conteos; si el turno no ha llegado, espera', async () => {
    const e = closed({ counts: [] });
    const calls = await apply(new ShiftClosedHandler(), e);
    expect(calls.map((c) => c.op)).toEqual(['exists', 'close']);
    await expect(apply(new ShiftClosedHandler(), e, 0)).rejects.toBeInstanceOf(
      MissingDependencyError,
    );
  });

  it('acepta un esperado negativo: salió más efectivo del registrado', async () => {
    const calls = await apply(
      new ShiftClosedHandler(),
      closed({ counts: [count({ expected: '-10.00' })] }),
    );
    expect(calls[0]?.args).toMatchObject({ data: [{ expected: '-10.00' }] });
  });

  it('no cierra un turno cerrado ni de otra terminal', async () => {
    await expect(
      apply(new ShiftClosedHandler(), closed(), 0),
    ).rejects.toBeInstanceOf(RejectEventError);
  });

  it.each([
    ['counts que no es lista', { counts: null }],
    ['conteo nulo', { counts: [null] }],
    ['contado negativo', { counts: [count({ counted: '-1' })] }],
    ['billetes inválidos', { counts: [count({ denominations: { x: 1 } })] }],
    ['nota larga', { notes: 'x'.repeat(501) }],
  ])('rechaza %s', async (_name, patch) => {
    await expect(
      apply(new ShiftClosedHandler(), closed(patch)),
    ).rejects.toBeInstanceOf(RejectEventError);
  });
});
