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
