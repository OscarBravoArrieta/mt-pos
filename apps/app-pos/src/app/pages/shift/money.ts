/** Billetes y monedas en circulación, de mayor a menor. */
export const DENOMINATIONS = [
  100000, 50000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50,
] as const;

/**
 * Lee un monto escrito como en Colombia (`100000`, `100.000`, `1.250,50`) y lo
 * devuelve como decimal en texto. `null` si no se entiende: `100.50` se
 * rechaza, porque el punto separa miles.
 */
export function parseAmount(text: string): string | null {
  const match = /^(\d{1,12}|\d{1,3}(?:\.\d{3}){1,3})(?:,(\d{1,2}))?$/.exec(
    text.replace(/[\s$]/g, ''),
  );
  if (!match) return null;
  const whole = match[1].replaceAll('.', '');
  return match[2] ? `${whole}.${match[2]}` : whole;
}

/** `-1250.50` → `-$ 1.250,50`. Trabaja sobre el texto: no pierde centavos. */
export function formatAmount(decimal: string): string {
  const [, sign, whole, cents] =
    /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(decimal) ?? [];
  if (whole === undefined) return decimal;
  const grouped = whole.replace(/\B(?=(\d{3})+$)/g, '.');
  const tail = cents && Number(cents) > 0 ? `,${cents.padEnd(2, '0')}` : '';
  return `${sign}$ ${grouped}${tail}`;
}
