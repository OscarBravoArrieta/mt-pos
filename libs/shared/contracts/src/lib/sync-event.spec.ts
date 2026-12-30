import type {
  CashMovementRecordedEvent,
  CashMovementRecordedPayload,
} from './events/cash-movement-recorded';
import type {
  DrawerOpenedEvent,
  DrawerOpenedPayload,
} from './events/drawer-opened';
import type {
  SaleCompletedEvent,
  SaleCompletedPayload,
} from './events/sale-completed';
import {
  SYNC_PROTOCOL_VERSION,
  type JsonValue,
  type SyncEvent,
  type SyncEventDraft,
} from './sync-event';

describe('contrato del evento de sync', () => {
  it('la versión del protocolo es un entero positivo', () => {
    expect(Number.isInteger(SYNC_PROTOCOL_VERSION)).toBe(true);
    expect(SYNC_PROTOCOL_VERSION).toBeGreaterThan(0);
  });

  it('el payload solo acepta valores serializables a JSON', () => {
    expectTypeOf<{ total: string; lines: string[] }>().toExtend<JsonValue>();
    // Un campo nuevo se agrega como opcional (compatibilidad del protocolo).
    expectTypeOf<{ total: string; note?: string }>().toExtend<JsonValue>();
    expectTypeOf<{ when: Date }>().not.toExtend<JsonValue>();
    expectTypeOf<{ amount: bigint }>().not.toExtend<JsonValue>();
    expectTypeOf<() => void>().not.toExtend<JsonValue>();
  });

  it('el evento enviado es el borrador más localSeq', () => {
    expectTypeOf<SyncEvent>().toExtend<SyncEventDraft>();
    expectTypeOf<SyncEvent['localSeq']>().toEqualTypeOf<number>();
  });
});

describe('evento CashMovementRecorded', () => {
  it('su payload es JSON y el tipo de evento es literal', () => {
    expectTypeOf<CashMovementRecordedPayload>().toExtend<JsonValue>();
    expectTypeOf<
      CashMovementRecordedEvent['eventType']
    >().toEqualTypeOf<'CashMovementRecorded'>();
  });
});

describe('evento DrawerOpened', () => {
  it('su payload es JSON y el tipo de evento es literal', () => {
    expectTypeOf<DrawerOpenedPayload>().toExtend<JsonValue>();
    expectTypeOf<
      DrawerOpenedEvent['eventType']
    >().toEqualTypeOf<'DrawerOpened'>();
  });
});

describe('evento SaleCompleted', () => {
  it('su payload es JSON y el tipo de evento es literal', () => {
    expectTypeOf<SaleCompletedPayload>().toExtend<JsonValue>();
    expectTypeOf<
      SaleCompletedEvent['eventType']
    >().toEqualTypeOf<'SaleCompleted'>();
  });
});
