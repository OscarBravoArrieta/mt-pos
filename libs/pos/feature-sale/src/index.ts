// Venta en la caja: funciona sin red (regla 1) y escribe la venta, el
// consecutivo y su evento SaleCompleted en una sola transacción (reglas 4 y 6).
export {
  SaleError,
  completeSale,
  type CompleteSaleInput,
  type CompletedSale,
  type SaleContext,
  type SaleErrorCode,
  type SaleLineInput,
} from './lib/complete-sale';
// Escaneo: código de barras o etiqueta de báscula → variante y cantidad, sin red.
export {
  ScanError,
  resolveScan,
  type ScanErrorCode,
  type ScannedItem,
} from './lib/resolve-scan';
