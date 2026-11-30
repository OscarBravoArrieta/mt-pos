import { TaxEngineError } from './errors';
import type { TaxRateData } from './types';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const COLOMBIA_OFFSET_MS = 5 * 60 * 60 * 1000; // UTC−5, sin horario de verano

/**
 * Medianoche de un día en hora de Colombia (UTC−5, sin horario de verano).
 * Las vigencias de las tarifas usan esta hora: `colombiaStartOfDay('2026-01-01')`.
 * Rechaza fechas que no existen, como el 30 de febrero.
 */
export function colombiaStartOfDay(isoDate: string): Date {
  const date = new Date(`${isoDate}T00:00:00-05:00`);
  const roundTrip = Number.isNaN(date.getTime())
    ? ''
    : new Date(date.getTime() - COLOMBIA_OFFSET_MS).toISOString().slice(0, 10);
  if (!ISO_DATE.test(isoDate) || roundTrip !== isoDate) {
    throw new TaxEngineError(
      'INVALID_DATE',
      `"${isoDate}" no es una fecha AAAA-MM-DD válida`,
    );
  }
  return date;
}

function assertValidDate(at: Date): number {
  const time = at.getTime();
  if (Number.isNaN(time)) {
    throw new TaxEngineError(
      'INVALID_DATE',
      'La fecha de la venta no es válida',
    );
  }
  return time;
}

/** Vigencia coherente: `validFrom` válida y `validTo`, si existe, posterior. */
function assertValidPeriod(rate: TaxRateData): void {
  const from = rate.validFrom.getTime();
  const to = rate.validTo?.getTime();
  if (
    Number.isNaN(from) ||
    (to !== undefined && (Number.isNaN(to) || to <= from))
  ) {
    throw new TaxEngineError(
      'INVALID_RATE',
      `La tarifa ${rate.id} tiene una vigencia inválida`,
    );
  }
}

/**
 * Elige la tarifa vigente en `at` dentro de una serie (las versiones de una
 * misma tarifa, p. ej. bolsa $70 en 2025 y $73 en 2026).
 * Vigente: `validFrom ≤ at < validTo`; `validTo` nulo = sin fin.
 * Las tarifas con borrado lógico (`deletedAt`) nunca se aplican.
 */
export function resolveRate(
  series: readonly TaxRateData[],
  at: Date,
): TaxRateData {
  const time = assertValidDate(at);
  const active = series.filter((r) => r.deletedAt == null);
  active.forEach(assertValidPeriod);
  const inEffect = active.filter(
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

/**
 * Tarifa que aplica a un producto en `at`. `ProductTax` apunta a una tarifa
 * concreta (`assigned`); si tiene `seriesCode`, se usa la versión de esa
 * serie vigente en la fecha, buscada en `rates` (las tarifas cargadas).
 * La serie solo incluye tarifas del mismo impuesto y la misma forma de
 * cálculo, aunque otro impuesto use por error el mismo `seriesCode`.
 * Sin `seriesCode`, la tarifa asignada debe estar vigente.
 */
export function resolveAssignedRate(
  assigned: TaxRateData,
  rates: readonly TaxRateData[],
  at: Date,
): TaxRateData {
  if (assigned.seriesCode == null) {
    return resolveRate([assigned], at);
  }
  const series = [
    assigned,
    ...rates.filter(
      (r) =>
        r.id !== assigned.id &&
        r.seriesCode === assigned.seriesCode &&
        r.taxId === assigned.taxId &&
        r.calculation === assigned.calculation,
    ),
  ];
  return resolveRate(series, at);
}
