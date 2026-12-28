/**
 * Contenido del código QR del tiquete POS (Anexo DEE v1.0, §14.3): un campo
 * por línea y, al final, la URL de consulta de la DIAN (§14.4).
 *
 * La etiqueta del código único es «CUDE:». El ejemplo del anexo dice «CUFE:»
 * (heredado de la factura); la tabla dice «CUFE/CUDE». Queda como pregunta
 * para el proveedor (`docs/specs/fiscal.md`).
 */
export interface PosQrFields {
  readonly documentNumber: string;
  readonly issueDate: string;
  /** Con zona horaria, `HH:MM:SS-05:00`. */
  readonly issueTime: string;
  readonly issuerNit: string;
  readonly buyerId: string;
  /** `LegalMonetaryTotal/LineExtensionAmount`. */
  readonly lineExtensionAmount: string;
  /** `TaxTotal` del tributo 01. */
  readonly ivaAmount: string;
  /** Suma de los `TaxTotal` de los demás tributos. */
  readonly otherTaxesAmount: string;
  readonly payableAmount: string;
  readonly cude: string;
  readonly qrUrl: string;
}

/** `label`: la factura usa los mismos campos con la etiqueta «CUFE» (§11.7). */
export function posTicketQrText(
  fields: PosQrFields,
  label: 'CUDE' | 'CUFE' = 'CUDE',
): string {
  return [
    `NumFac: ${fields.documentNumber}`,
    `FecFac: ${fields.issueDate}`,
    `HorFac: ${fields.issueTime}`,
    `NitFac: ${fields.issuerNit}`,
    `DocAdq: ${fields.buyerId}`,
    `ValFac: ${fields.lineExtensionAmount}`,
    `ValIva: ${fields.ivaAmount}`,
    `ValOtroIm: ${fields.otherTaxesAmount}`,
    `ValTolFac: ${fields.payableAmount}`,
    `${label}: ${fields.cude}`,
    fields.qrUrl,
  ].join('\n');
}
