// Sincronización de la caja: outbox y (más adelante) el cliente de sync.
// Protocolo: docs/arquitectura.md §2. Pasos para un evento nuevo: skill
// .claude/skills/nuevo-evento-sync.
export {
  TRANSACTION_CONTROL,
  type LocalDatabase,
  type LocalTransaction,
  type SqlRow,
  type SqlValue,
} from './lib/local-database';
export {
  appendToOutbox,
  readOutboxEvent,
  type NewSyncEvent,
  type OutboxContext,
  type OutboxRow,
} from './lib/outbox';
export {
  SyncTransportError,
  createGraphqlSyncTransport,
  type FetchLike,
  type SyncTransport,
} from './lib/sync-transport';
export {
  SyncWorker,
  type PushRoundResult,
  type SyncWorkerContext,
  type SyncWorkerOptions,
} from './lib/sync-worker';
export type { SyncServerInfo } from './lib/sync-transport';
