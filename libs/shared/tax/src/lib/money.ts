import { Decimal } from 'decimal.js';
import { TaxEngineError } from './errors';

/**
 * Decimal propio del motor: no toca la configuración global de decimal.js,
 * que podrían usar otras librerías en la misma app.
 */
export const TaxDecimal = Decimal.clone({
  precision: 40,
  rounding: Decimal.ROUND_HALF_UP,
});

export type Dec = InstanceType<typeof TaxDecimal>;

export const ZERO: Dec = new TaxDecimal(0);
export const ONE: Dec = new TaxDecimal(1);
export const HUNDRED: Dec = new TaxDecimal(100);

// Solo notación decimal simple: rechaza '', 'NaN', 'Infinity', '1e5', ' 2'.
const DECIMAL_PATTERN = /^-?\d+(\.\d+)?$/;

/** Convierte un string decimal en `Dec`. Nunca acepta `number`. */
export function parseDecimal(value: string, field: string): Dec {
  if (!DECIMAL_PATTERN.test(value)) {
    throw new TaxEngineError(
      'INVALID_AMOUNT',
      `${field}: "${value}" no es un decimal válido`,
    );
  }
  return new TaxDecimal(value);
}

/** Redondeo del motor: 2 decimales, mitad hacia arriba. */
export function round2(value: Dec): Dec {
  return value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

export function sum(values: readonly Dec[]): Dec {
  return values.reduce((acc, v) => acc.plus(v), ZERO);
}

/** Dinero y bases: 2 decimales, como `Decimal(18,2)`. */
export function formatMoney(value: Dec): string {
  return value.toFixed(2, Decimal.ROUND_HALF_UP);
}

/** Tarifas y valores por unidad: 4 decimales, como `Decimal(9,4)` y `Decimal(18,4)`. */
export function formatRate(value: Dec): string {
  return value.toFixed(4, Decimal.ROUND_HALF_UP);
}
