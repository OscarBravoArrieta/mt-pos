import type { SyncEventDraft } from '../sync-event';

/** Venta cerrada en la caja. Hecho inmutable: se corrige con devolución (regla 2). */
export const SALE_COMPLETED = 'SaleCompleted' as const;

// Todo como `type` (no `interface`): una interface no es asignable a JsonValue.
// Dinero, cantidades y tarifas como string decimal; fechas en ISO 8601.

/** Clase del tributo, espejo del enum `TaxKind` del esquema del tenant. */
export type SaleCompletedTaxKind =
  'VAT' | 'CONSUMPTION' | 'HEALTHY' | 'WITHHOLDING' | 'OTHER';

/** Cálculo de la tarifa, espejo del enum `TaxCalculation` del esquema del tenant. */
export type SaleCompletedTaxCalculation = 'PERCENT' | 'PER_UNIT';

/** Copia de la tarifa aplicada (salida de libs/shared/tax, `SaleLineTax`). */
export type SaleCompletedTax = {
  readonly id: string;
  readonly taxId: string;
  readonly rate: string | null;
  readonly amountPerUnit: string | null;
  readonly base: string;
  readonly taxableUnits: string | null;
  readonly amount: string;
  /**
   * Clase y código DIAN del tributo al vender: el documento fiscal se arma con
   * esta copia, no con el `Tax` de hoy. Opcionales: las cajas anteriores no
   * los envían.
   */
  readonly kind?: SaleCompletedTaxKind;
  readonly dianTaxCode?: string | null;
  /**
   * Versión de la tarifa aplicada (`TaxRate.id`), cómo se calculó y la unidad
   * gravada (PER_UNIT, p. ej. "100ml"): copia completa de la tarifa (regla
   * 10). Opcionales: las cajas anteriores no los envían.
   */
  readonly rateId?: string;
  readonly calculation?: SaleCompletedTaxCalculation;
  readonly unitBasis?: string | null;
};

export type SaleCompletedLine = {
  readonly id: string;
  readonly lineNumber: number;
  readonly variantId: string;
  /** Copia del nombre al momento de la venta. */
  readonly description: string;
  readonly quantity: string;
  readonly unitPrice: string;
  readonly discountAmount: string;
  readonly subtotal: string;
  readonly taxTotal: string;
  readonly total: string;
  readonly taxes: readonly SaleCompletedTax[];
};

export type SaleCompletedPayment = {
  readonly id: string;
  readonly paymentMethodId: string;
  readonly amount: string;
  readonly tendered: string | null;
  readonly change: string | null;
};

/**
 * Movimiento de inventario de la venta (regla 5: el stock es la suma de
 * movimientos). `quantity` es **negativa**: sale del inventario.
 */
export type SaleCompletedMovement = {
  readonly id: string;
  readonly warehouseId: string;
  readonly variantId: string;
  readonly quantity: string;
  readonly unitCost: string;
  readonly totalCost: string;
};

/**
 * Documento fiscal emitido en la caja con el consecutivo de su propio rango
 * (regla 6). `uniqueCode` es el CUDE calculado en la caja; mientras no exista
 * libs/shared/fiscal-co, la prueba de concepto envía un marcador.
 */
export type SaleCompletedFiscalDocument = {
  readonly id: string;
  readonly type: 'POS_EQUIVALENT' | 'INVOICE';
  readonly numberingRangeId: string | null;
  readonly prefix: string;
  readonly number: number;
  readonly issuedAt: string;
  readonly uniqueCode: string;
  readonly qrData: string;
  readonly isContingency: boolean;
};

export type SaleCompletedPayload = {
  readonly saleId: string;
  readonly branchId: string;
  readonly channel: 'COUNTER';
  readonly shiftId: string | null;
  readonly cashierId: string;
  readonly subtotal: string;
  readonly discountTotal: string;
  readonly taxTotal: string;
  readonly total: string;
  readonly lines: readonly SaleCompletedLine[];
  readonly payments: readonly SaleCompletedPayment[];
  readonly inventoryMovements: readonly SaleCompletedMovement[];
  readonly fiscalDocument: SaleCompletedFiscalDocument;
};

export type SaleCompletedEvent = SyncEventDraft<
  typeof SALE_COMPLETED,
  SaleCompletedPayload
>;
