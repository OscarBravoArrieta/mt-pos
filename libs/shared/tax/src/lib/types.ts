/** Espejo de los enums `TaxKind` y `TaxCalculation` del esquema del tenant. */
export type TaxKind =
  'VAT' | 'CONSUMPTION' | 'HEALTHY' | 'WITHHOLDING' | 'OTHER';
export type TaxCalculation = 'PERCENT' | 'PER_UNIT';

/**
 * Tarifa tal como la tiene la caja o el backend (`TaxRate` + datos de su `Tax`).
 * Los decimales llegan como string: desde Prisma, `decimal.toString()`.
 */
export interface TaxRateData {
  readonly id: string;
  readonly taxId: string;
  /** Código del impuesto: IVA, INC, INC_BOLSA, IBUA, ICUI... */
  readonly taxCode: string;
  readonly kind: TaxKind;
  readonly name: string;
  readonly calculation: TaxCalculation;
  /** Porcentaje (19 = 19 %). Obligatorio si `calculation` es PERCENT. */
  readonly rate?: string | null;
  /** Valor por unidad gravada. Obligatorio si `calculation` es PER_UNIT. */
  readonly amountPerUnit?: string | null;
  /** Unidad gravada, informativa: "unidad", "100ml". */
  readonly unitBasis?: string | null;
  /** Agrupa las versiones de una tarifa en el tiempo ("INC_BOLSA"). Nulo = sin versiones. */
  readonly seriesCode?: string | null;
  /** Inicio de vigencia, inclusive. Medianoche en hora de Colombia. */
  readonly validFrom: Date;
  /** Fin de vigencia, exclusivo. Nulo = sin fin. */
  readonly validTo?: Date | null;
  /** Borrado lógico: una tarifa borrada nunca se aplica. */
  readonly deletedAt?: Date | null;
}

export interface AppliedTax {
  readonly rate: TaxRateData;
  /**
   * Unidades gravadas por cada unidad vendida (solo PER_UNIT). Por defecto 1.
   * Ej.: bebida de 400 ml con tarifa por 100 ml → "4".
   */
  readonly unitsPerItem?: string;
}

export interface TaxLineInput {
  readonly quantity: string;
  readonly unitPrice: string;
  /** Descuento total de la línea, en los mismos términos que el precio. */
  readonly discount?: string;
  readonly priceIncludesTax: boolean;
  /** Tarifas ya resueltas para la fecha de la venta. Sin IVA = excluido. */
  readonly taxes: readonly AppliedTax[];
}

/** Impuesto aplicado a una línea: copia de la tarifa, como `SaleLineTax`. */
export interface LineTaxResult {
  readonly taxId: string;
  readonly taxCode: string;
  readonly kind: TaxKind;
  readonly rateId: string;
  readonly calculation: TaxCalculation;
  readonly rate: string | null;
  readonly amountPerUnit: string | null;
  /**
   * PERCENT: base gravable en pesos.
   * PER_UNIT: unidades gravadas a 2 decimales, solo por compatibilidad con
   * cajas anteriores (`SaleLineTax.base` es `Decimal(18,2)`); usa `taxableUnits`.
   */
  readonly base: string;
  /** PER_UNIT: unidades gravadas a 4 decimales (`SaleLineTax.taxableUnits`). PERCENT: null. */
  readonly taxableUnits: string | null;
  readonly amount: string;
}

export interface TaxLineResult {
  /** round(quantity × unitPrice). */
  readonly gross: string;
  readonly discount: string;
  /** Base gravable después del descuento (`SaleLine.subtotal`). */
  readonly base: string;
  readonly taxes: readonly LineTaxResult[];
  readonly taxTotal: string;
  readonly total: string;
}

/** Resumen por impuesto y tarifa, para el `TaxTotal` del documento electrónico. */
export interface TaxSummaryEntry {
  readonly taxId: string;
  readonly taxCode: string;
  readonly kind: TaxKind;
  readonly calculation: TaxCalculation;
  readonly rate: string | null;
  readonly amountPerUnit: string | null;
  /** PERCENT: suma de bases en pesos. PER_UNIT: ver `taxableUnits`. */
  readonly base: string;
  /** PER_UNIT: suma de unidades gravadas a 4 decimales. PERCENT: null. */
  readonly taxableUnits: string | null;
  readonly amount: string;
}

export interface TaxDocumentResult {
  readonly lines: readonly TaxLineResult[];
  readonly gross: string;
  readonly discount: string;
  readonly base: string;
  readonly taxTotal: string;
  readonly total: string;
  readonly taxSummary: readonly TaxSummaryEntry[];
}
