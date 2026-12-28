/**
 * Datos de entrada de la nota de ajuste de tipo crédito al tiquete POS
 * (`CreditNoteTypeCode` 94). Anexo DEE v1.0, §8.12.1. Diseño y decisiones:
 * `docs/specs/fiscal.md`.
 */
import type { DianEnvironment } from './cude';
import type {
  PosBuyer,
  PosIssuer,
  PosLine,
  PosPayment,
  PosSoftware,
  PosTaxSubtotal,
  PosTotals,
  TaxLevelCode,
} from './pos-ticket-types';

export interface PosAdjustmentNoteDocument {
  readonly environment: DianEnvironment;
  /** Instante de emisión de la nota (no el del tiquete). */
  readonly issuedAt: Date;
  /**
   * Prefijo de la nota, 0 a 4 caracteres alfanuméricos ('' = sin prefijo). El
   * XML de la nota no lleva resolución de numeración, a diferencia del tiquete.
   */
  readonly prefix: string;
  /** Consecutivo de la nota, sin prefijo. */
  readonly number: string;
  /** Tiquete que se corrige. */
  readonly original: PosOriginalTicket;
  readonly correction: PosCorrection;
  readonly software: Pick<PosSoftware, 'providerNit' | 'softwareId'>;
  readonly issuer: PosIssuer;
  /**
   * El mismo adquiriente del tiquete (NABG01). Ausente: consumidor final.
   */
  readonly buyer?: PosNoteBuyer;
  /** Medio con que se devuelve el dinero. Siempre de contado. */
  readonly payments: readonly PosPayment[];
  /** Lo que se devuelve o se rebaja, en valores positivos. */
  readonly lines: readonly PosNoteLine[];
  /** Resumen por tributo y tarifa de la nota. */
  readonly taxSubtotals: readonly PosTaxSubtotal[];
  readonly totals: PosTotals;
  /** `cbc:Note`, texto libre (0..N, de 15 a 5000 caracteres cada una). */
  readonly notes?: readonly string[];
}

/** `BillingReference/InvoiceDocumentReference` (NABG02-NABG07). */
export interface PosOriginalTicket {
  /** `cbc:ID` del tiquete: prefijo y número, p. ej. `POS1001`. */
  readonly documentNumber: string;
  readonly cude: string;
  /** Instante de emisión del tiquete: su fecha sale igual que en su XML. */
  readonly issuedAt: Date;
}

/**
 * Concepto de corrección (§16.6): 1 devolución parcial, 2 anulación del
 * documento, 3 rebaja o descuento, 4 ajuste de precio, 5 otros.
 */
export type PosCorrectionCode = '1' | '2' | '3' | '4' | '5';

/** `DiscrepancyResponse` (NABF01-NABF04). */
export interface PosCorrection {
  readonly code: PosCorrectionCode;
  /** Explicación, de 20 a 5000 caracteres. */
  readonly description: string;
}

export interface PosNoteBuyer extends PosBuyer {
  /**
   * Responsabilidades del RUT (NAAK26). Obligatorias si se identifica con NIT;
   * sin NIT, por defecto `R-99-PN` («No aplica - Otros»).
   */
  readonly taxLevelCodes?: readonly TaxLevelCode[];
}

export interface PosNoteLine extends PosLine {
  /**
   * Valor comercial del producto. Obligatorio cuando el valor de la línea es
   * cero (regalo, bolsa sin precio) y solo en ese caso (NAAW01, NAAW03).
   */
  readonly referencePrice?: string;
}
