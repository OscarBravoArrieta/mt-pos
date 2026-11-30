/** Códigos de error del motor de impuestos (ver docs/specs/motor-impuestos.md §5). */
export type TaxEngineErrorCode =
  | 'INVALID_AMOUNT'
  | 'INVALID_DATE'
  | 'DISCOUNT_EXCEEDS_GROSS'
  | 'PER_UNIT_EXCEEDS_PRICE'
  | 'INVALID_RATE'
  | 'DUPLICATE_TAX'
  | 'NO_RATE_IN_EFFECT'
  | 'OVERLAPPING_RATES';

export class TaxEngineError extends Error {
  override readonly name = 'TaxEngineError';

  constructor(
    readonly code: TaxEngineErrorCode,
    message: string,
  ) {
    super(message);
  }
}
