import { Decimal } from 'decimal.js';
import { TaxEngineError, type TaxEngineErrorCode } from './errors';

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

/** Decimales máximos de cada tipo de valor, iguales a sus columnas del esquema. */
export const SCALE = {
  money: 2, // Decimal(18,2): precios, descuentos
  quantity: 4, // Decimal(18,4): cantidades, unidades gravadas
  rate: 4, // Decimal(9,4) y Decimal(18,4): tarifas y valores por unidad
} as const;

/**
 * Convierte un string decimal en `Dec`. Nunca acepta `number`.
 * Rechaza más decimales de los que guarda su columna (`maxDecimals`): si la
 * caja calculara con más precisión de la que se guarda, el backend no podría
 * reproducir el resultado (spec §5).
 */
export function parseDecimal(
  value: string,
  field: string,
  maxDecimals: number,
  code: TaxEngineErrorCode = 'INVALID_AMOUNT',
): Dec {
  if (!DECIMAL_PATTERN.test(value)) {
    throw new TaxEngineError(
      code,
      `${field}: "${value}" no es un decimal válido`,
    );
  }
  const parsed = new TaxDecimal(value);
  if (parsed.decimalPlaces() > maxDecimals) {
    throw new TaxEngineError(
      code,
      `${field}: "${value}" tiene más de ${maxDecimals} decimales`,
    );
  }
  return parsed;
}

/** Redondeo del motor: 2 decimales, mitad hacia arriba. */
export function round2(value: Dec): Dec {
  return value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

/** Cantidades y unidades gravadas: 4 decimales, mitad hacia arriba. */
export function round4(value: Dec): Dec {
  return value.toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
}

export function sum(values: readonly Dec[]): Dec {
  return values.reduce((acc, v) => acc.plus(v), ZERO);
}

/** Dinero y bases: 2 decimales, como `Decimal(18,2)`. */
export function formatMoney(value: Dec): string {
  return value.toFixed(2, Decimal.ROUND_HALF_UP);
}

/** Tarifas, valores por unidad y unidades gravadas: 4 decimales. */
export function formatRate(value: Dec): string {
  return value.toFixed(4, Decimal.ROUND_HALF_UP);
}

/** Cantidades y unidades gravadas: 4 decimales, como `Decimal(18,4)`. */
export const formatQuantity = formatRate;
