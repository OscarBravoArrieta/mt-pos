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
 * Aplica un tipo de evento. Corre dentro de la transacción que también
 * registra el evento en `ProcessedEvent`: o queda todo o no queda nada.
 */
export interface SyncEventHandler {
  readonly eventType: string;
  /** Versiones del protocolo que sabe aplicar (las que pueden seguir vivas en un outbox). */
  readonly protocolVersions: readonly number[];
  apply(tx: TxClient, event: SyncEvent, receivedAt: Date): Promise<void>;
}

/** Token de inyección de la lista de handlers. */
export const SYNC_EVENT_HANDLERS = Symbol('SYNC_EVENT_HANDLERS');
