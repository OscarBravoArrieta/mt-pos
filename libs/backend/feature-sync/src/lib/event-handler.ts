import type { Prisma } from '@mt-pos/backend-tenancy';
import type { SyncErrorCode, SyncEvent } from '@mt-pos/shared-contracts';

/** Cliente de Prisma dentro de la transacción en que se aplica el evento. */
export type TxClient = Prisma.TransactionClient;

/**
 * Regla de negocio que impide aplicar el evento: el resultado es REJECTED y el
 * sobre queda en `SyncRejection` para revisión. La caja no lo reenvía.
 * No se usa para «no cuadra» (stock negativo, precio distinto) ni para un
 * consecutivo repetido: la venta ya ocurrió y se registra igual.
 *
 * `detail` queda solo en el servidor; al cliente le llega `code`.
 */
export class RejectEventError extends Error {
  override readonly name = 'RejectEventError';

  constructor(
    readonly code: SyncErrorCode,
    readonly detail: string,
  ) {
    super(detail);
  }
}

/**
 * El evento choca con un hecho que ya está en el servidor y que no se puede
 * aplicar dos veces (p. ej. una venta cuyo `saleId` ya llegó con otro
 * evento): el resultado es CONFLICT, el sobre queda en `SyncConflict` y la
 * caja lo aparta para revisión. Nada se escribe y no se reintenta: el choque
 * no cambia con reintentar.
 *
 * `detail` queda solo en el servidor; al cliente le llega `code`.
 */
export class ConflictEventError extends Error {
  override readonly name = 'ConflictEventError';

  constructor(
    readonly code: SyncErrorCode,
    readonly detail: string,
  ) {
    super(detail);
  }
}

/**
 * Falta algo de lo que depende el evento y no hay una llave foránea que lo
 * diga: se trata igual que un P2003 (FAILED y la caja reintenta).
 */
export class MissingDependencyError extends Error {
  override readonly name = 'MissingDependencyError';
}

/**
 * Aplica un tipo de evento. Corre dentro de la transacción que también
 * registra el evento en `ProcessedEvent`: o queda todo o no queda nada.
 */
export interface SyncEventHandler {
  readonly eventType: string;
  /** Versiones del protocolo que sabe aplicar (las que pueden seguir vivas en un outbox). */
  readonly protocolVersions: readonly number[];
  /**
   * El hecho vale sin su turno: si la apertura del turno no llegó, se aplica
   * con `shiftId` nulo y queda una incidencia (docs/specs/turnos.md §3).
   */
  readonly appliesWithoutShift?: boolean;
  apply(tx: TxClient, event: SyncEvent, receivedAt: Date): Promise<void>;
}

/** Token de inyección de la lista de handlers. */
export const SYNC_EVENT_HANDLERS = Symbol('SYNC_EVENT_HANDLERS');
