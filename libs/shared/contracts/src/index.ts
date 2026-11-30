// Contratos compartidos entre la caja y el backend.
export {
  SYNC_PROTOCOL_VERSION,
  type JsonValue,
  type SyncEvent,
  type SyncEventDraft,
} from './lib/sync-event';
export {
  MAX_CLOCK_SKEW_MS,
  type SyncEventResult,
  type SyncEventStatus,
  type SyncPushRequest,
  type SyncPushResponse,
} from './lib/sync-push';
