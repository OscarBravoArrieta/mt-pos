export type FiscalErrorCode =
  | 'INVALID_DOCUMENT_NUMBER'
  | 'INVALID_DATE'
  | 'INVALID_TIME'
  | 'INVALID_AMOUNT'
  | 'INVALID_IDENTIFICATION'
  | 'INVALID_SOFTWARE_CREDENTIAL'
  | 'INVALID_CUDE'
  | 'INVALID_ENVIRONMENT'
  // Tiquete POS (XML UBL)
  | 'INVALID_TEXT'
  | 'INVALID_CODE'
  | 'INVALID_NUMBERING'
  | 'INVALID_LINE'
  | 'INVALID_TAX'
  | 'UNSUPPORTED_TAX'
  | 'INCONSISTENT_TOTALS'
  // Nota de ajuste
  | 'INVALID_REFERENCE';

/**
 * Error de datos fiscales. El mensaje nunca incluye el secreto, la cadena del
 * CUDE ni la identificación del comprador (regla 13 y datos personales).
 */
export class FiscalError extends Error {
  override readonly name = 'FiscalError';
  constructor(
    readonly code: FiscalErrorCode,
    message: string,
  ) {
    super(message);
  }
}
