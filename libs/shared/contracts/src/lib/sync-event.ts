/**
 * Contrato del protocolo de sincronización (docs/arquitectura.md §2).
 * Lo usan la caja, para escribir el outbox y enviar `syncPush`, y el backend,
 * para recibirlo. Un cambio de forma sube `SYNC_PROTOCOL_VERSION`, y el
 * backend debe seguir aceptando toda versión que pueda seguir viva en el
 * outbox de una caja offline (con un conversor a la actual), no solo la anterior.
 */
export const SYNC_PROTOCOL_VERSION = 1;

/** Valor serializable a JSON: lo único que puede viajar en un evento. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/**
 * Evento tal como se escribe en el outbox de la caja, antes de tener
 * `localSeq` (lo asigna SQLite con el autoincremental de `outbox.local_seq`).
 */
export interface SyncEventDraft<
  TType extends string = string,
  TPayload extends JsonValue = JsonValue,
> {
  /** UUIDv7 generado en la caja; clave de idempotencia del push (regla 3). */
  readonly eventId: string;
  readonly terminalId: string;
  /** Qué pasó, en pasado: `SaleCompleted`, `ShiftOpened`, `StockAdjusted`... */
  readonly eventType: TType;
  /** Agregado al que pertenece: `Sale`, `CashShift`, `RestaurantOrder`... */
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly payload: TPayload;
  readonly protocolVersion: number;
  /** ISO 8601 con la hora del dispositivo; el servidor guarda además la suya. */
  readonly occurredAt: string;
}

/** Evento enviado en `syncPush`: el borrador más su secuencia local. */
export interface SyncEvent<
  TType extends string = string,
  TPayload extends JsonValue = JsonValue,
> extends SyncEventDraft<TType, TPayload> {
  /** Orden estricto por terminal; idempotencia por `(terminalId, localSeq)`. */
  readonly localSeq: number;
}
