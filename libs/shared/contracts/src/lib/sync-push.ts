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
 * - `CONFLICT`: misma `(terminalId, localSeq)` con otro `eventId`, o el mismo
 *   `eventId` desde otra terminal. Queda para revisión y la caja sigue con
 *   los eventos siguientes sin detenerse.
 */
export type SyncEventStatus = 'APPLIED' | 'REJECTED' | 'FAILED' | 'CONFLICT';

export interface SyncEventResult {
  readonly eventId: string;
  readonly status: SyncEventStatus;
  /** Motivo legible para soporte; nunca datos sensibles. */
  readonly error?: string;
}

export interface SyncPushResponse {
  /** ISO 8601: hora del servidor al responder. */
  readonly serverTime: string;
  /** Versión mínima de protocolo que el servidor acepta en sesiones nuevas. */
  readonly serverProtocolMin: number;
  readonly results: readonly SyncEventResult[];
}

/** Desfase máximo entre la caja y el servidor antes de bloquear la venta. */
export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
