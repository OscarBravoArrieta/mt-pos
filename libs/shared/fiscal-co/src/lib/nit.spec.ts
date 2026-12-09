import { isValidNitCheckDigit, nitCheckDigit } from './nit';

const INVALID = expect.objectContaining({ code: 'INVALID_IDENTIFICATION' });

describe('nitCheckDigit', () => {
  // NIT públicos: DIAN, Bancolombia y Davivienda (residuos 7, 3 y 4).
  it.each([
    ['800197268', 4],
    ['890903938', 8],
    ['860034313', 7],
  ])('%s → %i', (nit, dv) => {
    expect(nitCheckDigit(nit)).toBe(dv);
  });

  // Sintéticos para la rama del residuo 0 o 1, donde el dígito es el residuo
  // (11 − residuo daría 11 o 10). Sumas calculadas a mano: 715 y 727.
  it('residuo 0 → 0 y residuo 1 → 1', () => {
    expect(nitCheckDigit('800197262')).toBe(0);
    expect(nitCheckDigit('800197266')).toBe(1);
  });

  it('acepta hasta 15 dígitos (los pesos de la DIAN) y rechaza 16', () => {
    expect(nitCheckDigit('123456789012345')).toBe(2); // suma 2066, residuo 9
    expect(() => nitCheckDigit('1234567890123456')).toThrow(INVALID);
  });

  it('rechaza puntos, guiones o dígito incluido', () => {
    expect(() => nitCheckDigit('800.197.268')).toThrow(INVALID);
    expect(() => nitCheckDigit('800197268-4')).toThrow(INVALID);
    expect(() => nitCheckDigit('')).toThrow(INVALID);
  });
});

describe('isValidNitCheckDigit', () => {
  it('acepta el dígito correcto y rechaza los demás', () => {
    expect(isValidNitCheckDigit('800197268', '4')).toBe(true);
    expect(isValidNitCheckDigit('800197262', '0')).toBe(true);
    expect(isValidNitCheckDigit('800197268', '5')).toBe(false);
    expect(isValidNitCheckDigit('800197268', '')).toBe(false);
    expect(isValidNitCheckDigit('abc', '4')).toBe(false);
  });
});
