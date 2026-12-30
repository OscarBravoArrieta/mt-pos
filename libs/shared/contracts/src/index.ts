// Contratos compartidos entre la caja y el backend.
export {
  SYNC_PROTOCOL_VERSION,
  type JsonValue,
  type SyncEvent,
  type SyncEventDraft,
} from './lib/sync-event';
export {
  MAX_CLOCK_SKEW_MS,
  type SyncErrorCode,
  type SyncEventResult,
  type SyncEventStatus,
  type SyncPushRequest,
  type SyncPushResponse,
} from './lib/sync-push';
export {
  DEVICE_PLATFORMS,
  type DeviceAuthErrorCode,
  type DevicePairingRequest,
  type DevicePairingResponse,
  type DevicePlatform,
  type DeviceTokenRequest,
  type DeviceTokenResponse,
} from './lib/device-auth';
export {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  type ActivateRequest,
  type AuthSession,
  type LoginRequest,
  type PinErrorCode,
  type SelectTenantRequest,
  type SessionTenant,
  type SessionUser,
  type UserAuthErrorBody,
  type UserAuthErrorCode,
} from './lib/user-auth';
export {
  SALE_COMPLETED,
  type SaleCompletedEvent,
  type SaleCompletedFiscalDocument,
  type SaleCompletedLine,
  type SaleCompletedMovement,
  type SaleCompletedPayload,
  type SaleCompletedPayment,
  type SaleCompletedTax,
  type SaleCompletedTaxCalculation,
  type SaleCompletedTaxKind,
} from './lib/events/sale-completed';
export {
  DRAWER_NOTE_MAX_LENGTH,
  DRAWER_OPENED,
  DRAWER_REASONS,
  type DrawerOpenedEvent,
  type DrawerOpenedPayload,
  type DrawerReason,
} from './lib/events/drawer-opened';
export {
  CASH_MOVEMENT_NOTE_MAX_LENGTH,
  CASH_MOVEMENT_REASONS,
  CASH_MOVEMENT_RECORDED,
  cashMovementNeedsNote,
  type CashMovementReason,
  type CashMovementRecordedEvent,
  type CashMovementRecordedPayload,
  type CashMovementType,
} from './lib/events/cash-movement-recorded';
export {
  SHIFT_CLOSED,
  SHIFT_NOTES_MAX_LENGTH,
  SHIFT_OPENED,
  type ShiftClosedCount,
  type ShiftClosedEvent,
  type ShiftClosedPayload,
  type ShiftOpenedEvent,
  type ShiftOpenedPayload,
} from './lib/events/cash-shift';
export {
  SYNC_PULL_DEFAULT_LIMIT,
  SYNC_PULL_MAX_LIMIT,
  type BarcodeData,
  type NumberingRangeData,
  type PaymentMethodData,
  type PosUserData,
  type ProductVariantData,
  type RoleData,
  type ScaleLabelFormatData,
  type SyncChange,
  type SyncEntity,
  type SyncPullRequest,
  type SyncPullResponse,
  type TaxRateSyncData,
  type TerminalData,
  type VariantTaxData,
} from './lib/sync-pull';
export {
  EVENT_CAPABILITIES,
  SYNC_CAPABILITIES,
  type SyncCapability,
} from './lib/sync-capabilities';
