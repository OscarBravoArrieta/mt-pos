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
export { DrawerOpenedHandler } from './lib/handlers/drawer-opened.handler';
export { SaleCompletedHandler } from './lib/handlers/sale-completed.handler';
export {
  applyStockMovements,
  groupStockDeltas,
  type StockBalanceDelta,
  type StockMovementDelta,
} from './lib/stock/stock-balance';
export {
  reconcileStock,
  type NegativeStock,
  type StockDifference,
  type StockKey,
  type StockReconcileReport,
} from './lib/stock/stock-reconcile';
export {
  CHANGE_LOG_COMPACTION_BATCH,
  CHANGE_LOG_COMPACTION_HORIZON_DAYS,
  CHANGE_LOG_COMPACTION_INDEX,
  ChangeLogCompactionError,
  compactChangeLog,
  type ChangeLogCompactionErrorCode,
  type ChangeLogCompactionReport,
} from './lib/change-log/change-log-compaction';
