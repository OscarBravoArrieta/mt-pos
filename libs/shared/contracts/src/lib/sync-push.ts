import type { SyncEvent } from './sync-event';

/**
 * Lote que la caja envía en la mutación `syncPush` (docs/arquitectura.md §2).
 * Los eventos van en orden de `localSeq`.
 */
export interface SyncPushRequest {
  readonly terminalId: string;
  /**
   * ISO 8601: hora del dispositivo **al enviar** el lote. El bloqueo por
   * desfase de reloj compara este valor con `serverTime`, nunca con el
   * `occurredAt` de un evento: una venta hecha offline a las 10:00 y enviada
   * a las 14:00 no es desfase.
   */
  readonly deviceSentAt: string;
  /** Versión de la app de la caja, para soporte y para exigir actualización. */
  readonly appVersion: string;
  /** Versión del protocolo con que la caja arma el lote. */
  readonly protocolVersion: number;
  readonly events: readonly SyncEvent[];
}

/**
 * Resultado de un evento:
 * - `APPLIED`: aplicado, ahora o antes (duplicado).
 * - `REJECTED`: regla de negocio; queda en el servidor para revisión. La caja
 *   no lo reenvía.
 * - `FAILED`: error técnico; la caja lo reintenta.
 * - `CONFLICT`: misma `(terminalId, localSeq)` con otro `eventId`, el mismo
 *   `eventId` desde otra terminal, o una venta cuyo `saleId` ya llegó con
 *   otro evento (`SALE_ID_EXISTS`). Queda para revisión y la caja sigue con
 *   los eventos siguientes sin detenerse.
 */
export type SyncEventStatus = 'APPLIED' | 'REJECTED' | 'FAILED' | 'CONFLICT';

/**
 * Código corto del motivo de un resultado distinto de APPLIED. El detalle
 * queda solo en el servidor (`SyncRejection`, `SyncConflict` y los logs):
 * al cliente nunca le llegan nombres de tablas, valores ni datos sensibles.
 */
export type SyncErrorCode =
  | 'TERMINAL_MISMATCH' // el evento es de otra terminal que el lote
  | 'EVENT_FROM_OTHER_TERMINAL' // el mismo eventId llegó desde otra terminal
  | 'LOCAL_SEQ_REUSED' // la (terminalId, localSeq) ya la usó otro evento
  | 'SALE_ID_EXISTS' // la venta (saleId) ya llegó con otro evento
  | 'UNSUPPORTED_EVENT_TYPE'
  | 'UNSUPPORTED_PROTOCOL_VERSION'
  | 'INVALID_PAYLOAD'
  | 'MISSING_DEPENDENCY' // falta algo de lo que depende (turno, producto...); se reintenta
  | 'DEPENDENCY_TIMEOUT' // la dependencia no llegó a tiempo; pasa a revisión
  | 'DUPLICATE_UNIQUE_VALUE'
  | 'TECHNICAL_ERROR'; // error técnico; se reintenta

export interface SyncEventResult {
  readonly eventId: string;
  readonly status: SyncEventStatus;
  readonly error?: SyncErrorCode;
}

export interface SyncPushResponse {
  /** ISO 8601: hora del servidor al responder. */
  readonly serverTime: string;
  /** Versión mínima de protocolo que el servidor acepta en sesiones nuevas. */
  readonly serverProtocolMin: number;
  readonly results: readonly SyncEventResult[];
  /**
   * Mayor `localSeq` que el servidor recibió de esta terminal (BigInt en
   * texto), o `null` si no ha recibido nada. Si el `local_seq` de la caja va
   * atrás, su base es una copia vieja restaurada o clonada: la caja deja de
   * vender (regla 6). Una caja de una versión anterior lo ignora.
   */
  readonly lastReceivedSeq?: string | null;
  /**
   * Hora (ISO, del servidor) del último desbloqueo de base vieja que hizo
   * soporte para esta terminal (`app-backend:clear-stale-base`), o `null`.
   * La caja borra su marca `stale_since` si es anterior y ya no va atrás de
   * `lastReceivedSeq`. Solo se pide si el servidor anuncia
   * `staleBaseClearance`.
   */
  readonly staleClearedAt?: string | null;
}

/** Desfase máximo entre la caja y el servidor antes de bloquear la venta. */
export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
