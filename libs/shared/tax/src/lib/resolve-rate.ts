import { TaxEngineError } from './errors';
import type { TaxRateData } from './types';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Medianoche de un día en hora de Colombia (UTC−5, sin horario de verano).
 * Las vigencias de las tarifas usan esta hora: `colombiaStartOfDay('2026-01-01')`.
 */
export function colombiaStartOfDay(isoDate: string): Date {
  const date = new Date(`${isoDate}T00:00:00-05:00`);
  if (!ISO_DATE.test(isoDate) || Number.isNaN(date.getTime())) {
    throw new TaxEngineError(
      'INVALID_AMOUNT',
      `"${isoDate}" no es una fecha AAAA-MM-DD`,
    );
  }
  return date;
}

/**
 * Elige la tarifa vigente en `at` dentro de una serie (las versiones de una
 * misma tarifa, p. ej. bolsa $70 en 2025 y $73 en 2026).
 * Vigente: `validFrom ≤ at < validTo`; `validTo` nulo = sin fin.
 */
export function resolveRate(
  series: readonly TaxRateData[],
  at: Date,
): TaxRateData {
  const time = at.getTime();
  const inEffect = series.filter(
    (r) =>
      r.validFrom.getTime() <= time &&
      (r.validTo == null || time < r.validTo.getTime()),
  );

  if (inEffect.length === 0) {
    throw new TaxEngineError(
      'NO_RATE_IN_EFFECT',
      `Ninguna tarifa vigente el ${at.toISOString()}`,
    );
  }
  if (inEffect.length > 1) {
    throw new TaxEngineError(
      'OVERLAPPING_RATES',
      `Tarifas con vigencia superpuesta el ${at.toISOString()}: ${inEffect
        .map((r) => r.id)
        .join(', ')}`,
    );
  }
  return inEffect[0];
}
