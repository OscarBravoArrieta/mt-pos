// Sincronización caja → nube: mutación syncPush y handlers de eventos.
export { SyncModule } from './lib/sync.module';
export { SyncPushService, SERVER_PROTOCOL_MIN } from './lib/sync-push.service';
export { SyncPullService } from './lib/sync-pull.service';
export {
  RejectEventError,
  SYNC_EVENT_HANDLERS,
  type SyncEventHandler,
  type TxClient,
} from './lib/event-handler';
export { SaleCompletedHandler } from './lib/handlers/sale-completed.handler';
