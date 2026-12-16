import { scryptSync } from 'node:crypto';
import {
  DEFAULT_PIN_HASH_PARAMS,
  hashPin,
  isPinHash,
  pinProblem,
  verifyPin,
} from './pin';

/** Parámetros bajos para que las pruebas sean rápidas. */
const FAST = { log2N: 10, r: 8, p: 1 };

describe('pinProblem', () => {
  it.each(['482913', '305871', '120934'])('%s es un PIN válido', (pin) => {
    expect(pinProblem(pin)).toBeNull();
  });

  it.each(['12345', '1234567', '12a456', '', ' 48291', '４８２９１３'])(
    '%j no tiene el formato',
    (pin) => {
      expect(pinProblem(pin)).toBe('FORMAT');
    },
  );

  it.each([
    '000000',
    '999999',
    '123456',
    '012345',
    '987654',
    '654321',
    '121212',
    '123123',
    '909090',
  ])('%s es trivial', (pin) => {
    expect(pinProblem(pin)).toBe('TRIVIAL');
  });

  it('rechaza lo que no es texto', () => {
    expect(pinProblem(482913)).toBe('FORMAT');
    expect(pinProblem(null)).toBe('FORMAT');
  });
});

describe('hashPin y verifyPin', () => {
  it('el formato es el de las contraseñas, con N = 2^15 por defecto', async () => {
    expect(DEFAULT_PIN_HASH_PARAMS).toEqual({ log2N: 15, r: 8, p: 1 });
    const stored = await hashPin('482913', FAST);
    expect(stored).toMatch(/^scrypt\$10\$8\$1\$[\w-]{22}\$[\w-]{43}$/);
    expect(isPinHash(stored)).toBe(true);
  });

  it('verifica el PIN correcto y rechaza otro', async () => {
    const stored = await hashPin('482913', FAST);
    expect(await verifyPin('482913', stored)).toBe(true);
    expect(await verifyPin('482914', stored)).toBe(false);
  });

  it('cada hash lleva su sal', async () => {
    const a = await hashPin('482913', FAST);
    const b = await hashPin('482913', FAST);
    expect(a).not.toBe(b);
  });

  it('coincide con scrypt de OpenSSL (node:crypto): mismo resultado en backend y caja', async () => {
    const stored = await hashPin('305871', FAST);
    const [, , , , salt, key] = stored.split('$');
    const expected = scryptSync('305871', Buffer.from(salt, 'base64url'), 32, {
      N: 2 ** 10,
      r: 8,
      p: 1,
    });
    expect(Buffer.from(key, 'base64url').equals(expected)).toBe(true);
  });

  it('un hash manipulado o vacío no verifica ni congela la caja', async () => {
    expect(await verifyPin('482913', null)).toBe(false);
    expect(await verifyPin('482913', '')).toBe(false);
    expect(await verifyPin('482913', '!')).toBe(false);
    // Costo absurdo (N = 2^30): se rechaza sin calcular.
    expect(
      await verifyPin(
        '482913',
        'scrypt$30$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      ),
    ).toBe(false);
    expect(isPinHash('scrypt$15$8$1$corto$corto')).toBe(false);
  });

  it('no genera hash de un PIN inválido', async () => {
    await expect(hashPin('123456', FAST)).rejects.toThrow();
  });
});
