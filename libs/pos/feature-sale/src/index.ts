// Venta en la caja: funciona sin red (regla 1) y escribe la venta, el
// consecutivo y su evento SaleCompleted en una sola transacción (reglas 4 y 6).
export {
  SaleError,
  completeSale,
  findCompletedSale,
  type CompleteSaleInput,
  type CompletedSale,
  type ConfirmedSale,
  type SaleContext,
  type SaleErrorCode,
  type SaleLineInput,
} from './lib/complete-sale';
// Cobro en curso tras un reinicio: ¿se confirmó, no ocurrió o no se sabe?
export {
  abandonCharge,
  beginCharge,
  resolvePendingSale,
  type PendingSale,
  type PendingSaleResolution,
  type PendingSaleUnknownReason,
} from './lib/pending-sale';
// Tiquete de una venta ya confirmada y su reimpresión, sin red.
export {
  printSaleReceipt,
  reprintSaleReceipt,
  type PrintReceiptContext,
  type PrintReceiptStatus,
} from './lib/print-sale-receipt';
export { RECEIPT_TEXTS_ES_CO, type ReceiptTexts } from './lib/receipt-texts';
// Escaneo: código de barras o etiqueta de báscula → variante y cantidad, sin red.
export {
  ScanError,
  resolveScan,
  type ScanErrorCode,
  type ScannedItem,
} from './lib/resolve-scan';
// Entrada del cajero con PIN, permisos y autorización del supervisor, sin red.
export {
  FIRST_LOCKOUT_MS,
  MAX_PIN_FAILURES,
  SignInError,
  authorize,
  listPosUsers,
  loadAbility,
  signIn,
  type CashierSession,
  type PosUserOption,
  type SessionClock,
  type SignInErrorCode,
} from './lib/cashier-session';
// Turnos de caja: abrir, cerrar con arqueo a ciegas y su puente para la pantalla.
export {
  closeShift,
  createShiftDesk,
  openShift,
  shiftState,
} from './lib/cash-shift';
export { ShiftError } from './lib/shift-error';
export { recordCashMovement } from './lib/cash-movement';
export * from './lib/shift-bridge';
// Registro de una apertura del cajón sin venta, antes de enviar el pulso.
export {
  DrawerOpeningError,
  recordDrawerOpening,
  type DrawerOpeningInput,
} from './lib/drawer-opening';
