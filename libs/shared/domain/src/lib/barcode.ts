/**
 * Lectura de códigos de barras, sin datos ni red: dígito de control GS1 y
 * etiquetas de báscula (docs/arquitectura.md §3). La caja la usa al escanear;
 * el backend puede usarla para validar lo que registra app-admin.
 */

/** Qué trae la etiqueta de báscula después del PLU. */
export type ScaleLabelValueKind = 'WEIGHT' | 'PRICE';

/**
 * Formato de la etiqueta de báscula (EAN-13):
 * `[prefijo y relleno][PLU][valor][dígito de control]`. El PLU y el valor van
 * pegados al dígito de control; los dígitos entre el prefijo y el PLU (p. ej.
 * un departamento) no se leen.
 */
export interface ScaleLabelFormat {
  /** Dígitos con los que empieza la etiqueta ("2", "20", "28"...). */
  readonly prefix: string;
  readonly pluLength: number;
  readonly valueLength: number;
  /** WEIGHT: gramos. PRICE: pesos. */
  readonly valueKind: ScaleLabelValueKind;
}

/**
 * Formato de una sucursal sin formatos configurados: prefijo 2 (rango GS1
 * 20–29 de uso interno), PLU de 5 dígitos y peso en gramos de 5 dígitos.
 * Ejemplo: 2 0 01234 01250 C → PLU 01234, 1,250 kg.
 */
export const DEFAULT_SCALE_LABEL_FORMAT: ScaleLabelFormat = {
  prefix: '2',
  pluLength: 5,
  valueLength: 5,
  valueKind: 'WEIGHT',
};

const EAN13_LENGTH = 13;
const DIGITS = /^\d+$/;

/**
 * Dígito de control GS1 (EAN-8, UPC-A, EAN-13, GTIN-14) para los dígitos sin
 * él: desde la derecha, pesos 3, 1, 3, 1...
 */
export function gs1CheckDigit(body: string): number {
  if (!DIGITS.test(body)) {
    throw new Error('El código debe tener solo dígitos');
  }
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    const digit = body.charCodeAt(body.length - 1 - i) - 48;
    sum += digit * (i % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

/** Longitudes GS1 que llevan dígito de control al final. */
const GS1_LENGTHS: ReadonlySet<number> = new Set([8, 12, 13, 14]);

/** ¿Es un código GS1 (8, 12, 13 o 14 dígitos)? No valida el dígito. */
export function isGs1Shaped(code: string): boolean {
  return DIGITS.test(code) && GS1_LENGTHS.has(code.length);
}

/** ¿El último dígito de un código GS1 es su dígito de control? */
export function hasValidGs1CheckDigit(code: string): boolean {
  if (!isGs1Shaped(code)) return false;
  return (
    gs1CheckDigit(code.slice(0, -1)) === code.charCodeAt(code.length - 1) - 48
  );
}

/**
 * Formas equivalentes de un código GS1 para buscarlo: el UPC-A de 12 dígitos
 * es el EAN-13 con un 0 delante, y un lector puede entregar cualquiera de
 * los dos. El primero es el código tal como llegó.
 */
export function gs1LookupForms(code: string): readonly string[] {
  if (!DIGITS.test(code)) return [code];
  if (code.length === 12) return [code, `0${code}`];
  if (code.length === 13 && code.startsWith('0')) return [code, code.slice(1)];
  return [code];
}

/** ¿El formato cabe en un EAN-13 y se puede leer? */
export function isValidScaleLabelFormat(format: ScaleLabelFormat): boolean {
  return (
    /^\d{1,3}$/.test(format.prefix) &&
    Number.isInteger(format.pluLength) &&
    Number.isInteger(format.valueLength) &&
    format.pluLength >= 1 &&
    format.pluLength <= 6 &&
    format.valueLength >= 1 &&
    format.valueLength <= 6 &&
    format.prefix.length + format.pluLength + format.valueLength + 1 <=
      EAN13_LENGTH &&
    (format.valueKind === 'WEIGHT' || format.valueKind === 'PRICE')
  );
}

export interface ScaleLabel {
  readonly format: ScaleLabelFormat;
  /** PLU sin ceros a la izquierda ("01234" → 1234). */
  readonly plu: number;
  /** Gramos (WEIGHT) o pesos (PRICE), entero. */
  readonly value: number;
}

/**
 * Lee una etiqueta de báscula con los formatos de la sucursal. Gana el
 * prefijo más largo que coincida; si no coincide ninguno (o el código no es
 * un EAN-13), devuelve `null`. No valida el dígito de control: quien llama
 * decide qué error mostrar (ver `hasValidGs1CheckDigit`).
 */
export function parseScaleLabel(
  code: string,
  formats: readonly ScaleLabelFormat[],
): ScaleLabel | null {
  if (code.length !== EAN13_LENGTH || !DIGITS.test(code)) return null;
  const format = formats
    .filter((f) => isValidScaleLabelFormat(f) && code.startsWith(f.prefix))
    .sort((a, b) => b.prefix.length - a.prefix.length)[0];
  if (!format) return null;
  const valueEnd = EAN13_LENGTH - 1;
  const valueStart = valueEnd - format.valueLength;
  const pluStart = valueStart - format.pluLength;
  return {
    format,
    plu: Number(code.slice(pluStart, valueStart)),
    value: Number(code.slice(valueStart, valueEnd)),
  };
}
