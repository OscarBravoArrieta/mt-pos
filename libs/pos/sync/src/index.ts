// Sincronización de la caja: outbox, worker de sync e identidad del dispositivo.
// Protocolo: docs/arquitectura.md §2 y §5. Pasos para un evento nuevo: skill
// .claude/skills/nuevo-evento-sync.
export {
  BACKGROUND_TRANSACTION,
  TRANSACTION_CONTROL,
  type LocalDatabase,
  type LocalTransaction,
  type SqlRow,
  type SqlValue,
  type TransactionOptions,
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
  graphqlRequest,
  type FetchLike,
  type GraphqlEndpoint,
} from './lib/graphql-client';
export {
  createGraphqlSyncTransport,
  type AccessTokenProvider,
  type SyncServerInfo,
  type SyncTransport,
} from './lib/sync-transport';
export {
  CredentialBusyError,
  DeviceSession,
  pairDevice,
  readCredential,
  type CredentialRead,
  type DeviceCredential,
  type DeviceCredentialStore,
  type DeviceSessionOptions,
} from './lib/device-session';
export { createSerialQueue, type SerialQueue } from './lib/serial-queue';
export {
  SyncWorker,
  type PushRoundResult,
  type SyncWorkerContext,
  type SyncWorkerOptions,
} from './lib/sync-worker';
export {
  normalizePairingInput,
  SYNC_BRIDGE_KEY,
  SYNC_IPC,
  type PairingFailure,
  type PairingResult,
  type SyncBridge,
  type SyncProblem,
  type SyncStatus,
} from './lib/sync-bridge';
export {
  BUSY_NOTICE_AFTER_MS,
  SyncRunner,
  type SyncRunnerOptions,
} from './lib/sync-runner';
export {
  applyPullPage,
  lastPulledVersion,
  pullChanges,
  TerminalMismatchError,
  type PullResult,
  type SyncPuller,
} from './lib/sync-pull';
