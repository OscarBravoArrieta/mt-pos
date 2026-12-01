import {
  SYNC_PROTOCOL_VERSION,
  type JsonValue,
  type SyncEvent,
  type SyncEventDraft,
} from '@mt-pos/shared-contracts';
import { isUuid, newId } from '@mt-pos/shared-domain';
import type { LocalTransaction } from './local-database';

/** Lo que el código de negocio describe; el resto lo completa `appendToOutbox`. */
export interface NewSyncEvent<
  TType extends string = string,
  TPayload extends JsonValue = JsonValue,
> {
  readonly eventType: TType;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly payload: TPayload;
}

/** Datos de la terminal y reloj del dispositivo, inyectados para poder probar. */
export interface OutboxContext {
  readonly terminalId: string;
  readonly now: () => Date;
}

// Columnas de `outbox` en libs/pos/local-db/migrations/local-sync.sql.
// `local_seq` lo asigna SQLite; `status` arranca en PENDING por defecto.
const INSERT_OUTBOX_SQL = `INSERT INTO outbox
  (event_id, event_type, aggregate_type, aggregate_id, payload, protocol_version, occurred_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)`;

/**
 * Escribe un evento en el outbox **dentro de la transacción** del cambio que
 * lo origina (CLAUDE.md, regla 4). Recibe el `tx` a propósito: no hay forma de
 * llamarla fuera de una transacción.
 *
 * ```ts
 * await db.transaction(async (tx) => {
 *   await tx.execute('INSERT INTO sale ...', [...]);
 *   await appendToOutbox(tx, ctx, { eventType: 'SaleCompleted', ... });
 * });
 * ```
 *
 * La columna `payload` guarda el **sobre** completo en JSON (sin `localSeq`,
 * que asigna SQLite). Para enviarlo, usa `readOutboxEvent`, que le une
 * `local_seq`: nunca envíes `JSON.parse(row.payload)` suelto.
 */
export async function appendToOutbox<
  TType extends string,
  TPayload extends JsonValue,
>(
  tx: LocalTransaction,
  ctx: OutboxContext,
  event: NewSyncEvent<TType, TPayload>,
): Promise<SyncEventDraft<TType, TPayload>> {
  for (const field of ['eventType', 'aggregateType', 'aggregateId'] as const) {
    if (event[field].trim() === '') {
      throw new Error(`appendToOutbox: ${field} no puede estar vacío`);
    }
  }
  // Un id inválido haría que el backend (columnas @db.Uuid) rechace el evento
  // para siempre, y un hecho del outbox no se puede corregir (regla 2).
  if (!isUuid(ctx.terminalId)) {
    throw new Error(
      'appendToOutbox: terminalId no es un UUID (¿la caja está enrolada?)',
    );
  }
  // Cualquier UUID: el agregado puede haber nacido fuera de la caja (p. ej. un
  // cliente importado). Lo que nace en la caja se crea con newId() (regla 3).
  if (!isUuid(event.aggregateId)) {
    throw new Error('appendToOutbox: aggregateId no es un UUID');
  }
  const occurredAt = ctx.now();
  if (Number.isNaN(occurredAt.getTime())) {
    throw new Error('appendToOutbox: la hora del dispositivo no es válida');
  }

  const draft: SyncEventDraft<TType, TPayload> = {
    eventId: newId(),
    terminalId: ctx.terminalId,
    eventType: event.eventType,
    aggregateType: event.aggregateType,
    aggregateId: event.aggregateId,
    payload: event.payload,
    protocolVersion: SYNC_PROTOCOL_VERSION,
    occurredAt: occurredAt.toISOString(),
  };

  await tx.execute(INSERT_OUTBOX_SQL, [
    draft.eventId,
    draft.eventType,
    draft.aggregateType,
    draft.aggregateId,
    JSON.stringify(draft),
    draft.protocolVersion,
    draft.occurredAt,
  ]);
  return draft;
}

/** Columnas del outbox que se necesitan para armar el evento a enviar. */
export interface OutboxRow {
  readonly local_seq: number;
  readonly payload: string;
}

/**
 * Arma el `SyncEvent` que se envía en `syncPush` a partir de una fila del
 * outbox: el sobre guardado más `localSeq`. Es la única forma correcta de
 * hacerlo; sin `localSeq`, el backend no puede deduplicar por
 * `(terminalId, localSeq)`.
 */
export function readOutboxEvent(row: OutboxRow): SyncEvent {
  if (!Number.isInteger(row.local_seq) || row.local_seq < 1) {
    throw new Error(`readOutboxEvent: local_seq inválido (${row.local_seq})`);
  }
  const draft = JSON.parse(row.payload) as SyncEventDraft;
  // Solo los campos del contrato: si una versión futura agrega otro al sobre,
  // un servidor que aún no lo conoce no rechaza el lote entero (regla 12).
  return {
    eventId: draft.eventId,
    terminalId: draft.terminalId,
    localSeq: row.local_seq,
    eventType: draft.eventType,
    aggregateType: draft.aggregateType,
    aggregateId: draft.aggregateId,
    payload: draft.payload,
    protocolVersion: draft.protocolVersion,
    occurredAt: draft.occurredAt,
  };
}
