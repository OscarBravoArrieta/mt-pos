/**
 * Datos de entrada de la factura electrónica de venta (`InvoiceTypeCode` 01).
 * Anexo Técnico de factura electrónica de venta v1.9, §6.1. Diseño y
 * decisiones: `docs/specs/fiscal.md` §6.
 *
 * Reutiliza los tipos del tiquete POS (`pos-ticket-types.ts`) en todo lo que
 * los dos anexos definen igual.
 */
import type { DianEnvironment } from './cude';
import type {
  BuyerIdType,
  PosAddress,
  PosBuyer,
  PosIssuer,
  PosLine,
  PosNumbering,
  PosPayment,
  PosSoftware,
  PosTaxSubtotal,
  PosTotals,
  TaxLevelCode,
} from './pos-ticket-types';

export interface ElectronicInvoiceDocument {
  readonly environment: DianEnvironment;
  /** Instante de emisión: de él salen `IssueDate` e `IssueTime`. */
  readonly issuedAt: Date;
  /** Consecutivo dentro del rango, sin prefijo. */
  readonly number: string;
  /** Rango de facturación: es distinto del rango del tiquete POS. */
  readonly numbering: PosNumbering;
  readonly software: Pick<PosSoftware, 'providerNit' | 'softwareId'>;
  readonly issuer: InvoiceIssuer;
  /** Ausente: consumidor final (`222222222222`). */
  readonly buyer?: InvoiceBuyer;
  /** Medios de pago. Siempre de contado en esta versión. */
  readonly payments: readonly PosPayment[];
  readonly lines: readonly InvoiceLine[];
  /** Resumen por tributo y tarifa (el `taxSummary` del motor de impuestos). */
  readonly taxSubtotals: readonly PosTaxSubtotal[];
  readonly totals: PosTotals;
  /** `cbc:Note`, texto libre (0..N, hasta 500 caracteres cada una). */
  readonly notes?: readonly string[];
}

/**
 * Responsabilidades fiscales de la factura (tabla 13.2.6.1 de la caja de
 * herramientas): agrega O-48 (IVA) y O-49 (no responsable de IVA).
 */
export type InvoiceTaxLevelCode = TaxLevelCode | 'O-48' | 'O-49';

export interface InvoiceIssuer extends Omit<
  PosIssuer,
  'taxLevelCodes' | 'email'
> {
  readonly taxLevelCodes: readonly InvoiceTaxLevelCode[];
  /**
   * Correo de recepción de documentos registrado ante la DIAN. Obligatorio:
   * si no corresponde, la DIAN rechaza la factura (FAJ71).
   */
  readonly email: string;
}

/** Documentos del comprador: los del tiquete y el NIT de otro país (50). */
export type InvoiceBuyerIdType = BuyerIdType | '50';

export interface InvoiceBuyer extends Omit<
  PosBuyer,
  'idType' | 'id' | 'email'
> {
  readonly idType: InvoiceBuyerIdType;
  /**
   * Sin DV, puntos ni guiones. Solo dígitos en los documentos colombianos;
   * letras y dígitos en los de extranjeros (21, 22, 41, 42, 47, 48 y 50).
   */
  readonly id: string;
  /** Correo donde recibe la factura. Obligatorio (FAK55). */
  readonly email: string;
  /** Responsabilidades del RUT. Sin NIT, por defecto `R-99-PN`. */
  readonly taxLevelCodes?: readonly InvoiceTaxLevelCode[];
  /** Dirección fiscal, en Colombia (opcional). */
  readonly fiscalAddress?: PosAddress;
}

export interface InvoiceLine extends PosLine {
  /**
   * Valor comercial del producto. Obligatorio cuando el valor de la línea es
   * cero (regalo, bolsa sin precio) y solo en ese caso (FAW01, FAW03).
   */
  readonly referencePrice?: string;
}
