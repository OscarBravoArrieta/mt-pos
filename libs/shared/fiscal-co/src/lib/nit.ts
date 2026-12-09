/**
 * Dígito de verificación del NIT (DIAN, módulo 11 con pesos primos).
 *
 * Se multiplica cada dígito, de derecha a izquierda, por 3, 7, 13, 17, 19, 23,
 * 29, 37, 41, 43, 47, 53, 59, 67 y 71; se suma y se toma el residuo módulo 11.
 * Si el residuo es 0 o 1, ese es el dígito; si no, 11 menos el residuo.
 */
import { FiscalError } from './fiscal-error';

const WEIGHTS = [3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71];

/** `nit`: solo dígitos, sin puntos, guiones ni dígito de verificación. */
export function nitCheckDigit(nit: string): number {
  if (!/^\d{1,15}$/.test(nit)) {
    throw new FiscalError(
      'INVALID_IDENTIFICATION',
      'NIT: solo dígitos (máximo 15), sin puntos, guiones ni dígito de verificación',
    );
  }
  let sum = 0;
  for (let i = 0; i < nit.length; i++) {
    sum += Number(nit[nit.length - 1 - i]) * WEIGHTS[i];
  }
  const remainder = sum % 11;
  return remainder > 1 ? 11 - remainder : remainder;
}

/** ¿`dv` es el dígito de verificación de `nit`? Falso si el NIT no es válido. */
export function isValidNitCheckDigit(nit: string, dv: string): boolean {
  if (!/^\d$/.test(dv) || !/^\d{1,15}$/.test(nit)) return false;
  return nitCheckDigit(nit) === Number(dv);
}
