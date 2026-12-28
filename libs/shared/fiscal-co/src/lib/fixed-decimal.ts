/**
 * Aritmética decimal exacta para validar los montos del documento: BigInt
 * escalado a 6 decimales (el máximo que admite el anexo, `PriceAmount`).
 * No calcula impuestos: los montos vienen del motor de impuestos; aquí solo se
 * comparan sumas y productos con las reglas de la DIAN.
 */
const SCALE = 6;
const FACTOR = 10n ** BigInt(SCALE);

/** Entero escalado: 1.5 → 1_500_000n. */
export type Fixed = bigint;

/** Convierte un decimal ya validado (sin signo, punto decimal, ≤ 6 decimales). */
export function toFixed(value: string): Fixed {
  const [integer, decimals = ''] = value.split('.');
  return BigInt(integer) * FACTOR + BigInt(decimals.padEnd(SCALE, '0'));
}

export function sum(values: readonly Fixed[]): Fixed {
  return values.reduce((total, value) => total + value, 0n);
}

/**
 * Escala del producto de dos `Fixed` (`a * b`). Dividir entre 100 (un
 * porcentaje) equivale a sumar 2 a la escala, sin perder decimales.
 */
export const PRODUCT_SCALE = SCALE * 2;

/**
 * `round()` de XPath 1.0 a entero: floor(x + 0.5). Es la comparación que usa
 * la DIAN en DEAX07, DEAV06, DEAU02, DEAU06 y DEAU14 (Anexo DEE v1.0, §8.2).
 * `scale`: cuántos decimales tiene `value` (6 para un `Fixed`).
 */
export function xpathRound(value: bigint, scale: number = SCALE): bigint {
  const factor = 10n ** BigInt(scale);
  const doubled = value * 2n + factor;
  const divisor = factor * 2n;
  // floor para positivos y negativos.
  return doubled >= 0n
    ? doubled / divisor
    : -((-doubled + divisor - 1n) / divisor);
}

/** Escalado → texto con `decimals` decimales; exige que no se pierda nada. */
export function formatFixed(value: Fixed, decimals: number): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const integer = abs / FACTOR;
  const fraction = (abs % FACTOR).toString().padStart(SCALE, '0');
  const kept = fraction.slice(0, decimals);
  if (/[1-9]/.test(fraction.slice(decimals))) {
    throw new RangeError(
      `formatFixed: ${value} no cabe en ${decimals} decimales`,
    );
  }
  const text = decimals > 0 ? `${integer}.${kept}` : `${integer}`;
  return negative ? `-${text}` : text;
}
