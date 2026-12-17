import {
  DEFAULT_SCRYPT_PARAMS,
  dummyPasswordHash,
  hashPassword,
  isAcceptablePassword,
  isPasswordHash,
  needsRehash,
  verifyPassword,
} from './password';

// scrypt real, envuelto para contar cuántas veces se calcula.
const scryptCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return {
    ...actual,
    scrypt: (...args: Parameters<typeof actual.scrypt>) => {
      scryptCalls.count += 1;
      return actual.scrypt(...args);
    },
  };
});

// Parámetros bajos para que las pruebas sean rápidas; los reales, una vez.
const FAST = { log2N: 10, r: 8, p: 1 };

describe('hashPassword y verifyPassword', () => {
  it('con los parámetros reales verifica la correcta y rechaza la errada', async () => {
    const stored = await hashPassword('caja-registradora-1');
    expect(stored).toMatch(/^scrypt\$17\$8\$1\$[\w-]{22}\$[\w-]{43}$/);
    await expect(verifyPassword('caja-registradora-1', stored)).resolves.toBe(
      true,
    );
    await expect(verifyPassword('caja-registradora-2', stored)).resolves.toBe(
      false,
    );
    expect(needsRehash(stored)).toBe(false);
    // N = 2^17 tres veces: con las pruebas en paralelo pasa de los 5 s por defecto.
  }, 30_000);

  it('usa sal aleatoria: la misma contraseña da hashes distintos', async () => {
    const a = await hashPassword('misma contraseña', FAST);
    const b = await hashPassword('misma contraseña', FAST);
    expect(a).not.toBe(b);
    await expect(verifyPassword('misma contraseña', b)).resolves.toBe(true);
  });

  it('normaliza a NFC: la tilde compuesta y la descompuesta son la misma', async () => {
    const stored = await hashPassword('contraseñá-larga', FAST);
    const decomposed = 'contraseñá-larga'.normalize('NFD');
    expect(decomposed).not.toBe('contraseñá-larga');
    await expect(verifyPassword(decomposed, stored)).resolves.toBe(true);
  });

  it('lo que no es un hash nunca verifica (el «!» de un invitado) y tarda lo mismo', async () => {
    for (const stored of [
      '!',
      '',
      'scrypt$17$8$1$corto$corto',
      'bcrypt$10$8$1$a$b',
      'scrypt$40$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    ]) {
      await dummyPasswordHash();
      const before = scryptCalls.count;
      await expect(verifyPassword('cualquier-cosa', stored)).resolves.toBe(
        false,
      );
      // Calcula scrypt igual (contra el hash de relleno): la cuenta sin
      // activar tarda lo mismo que una real y no se puede distinguir.
      expect(scryptCalls.count - before).toBe(1);
      expect(isPasswordHash(stored)).toBe(false);
    }
    expect(isPasswordHash(await hashPassword('una-contraseña', FAST))).toBe(
      true,
    );
    // Cinco verificaciones con los parámetros reales (N = 2^17).
  }, 30_000);

  it('needsRehash avisa cuando los parámetros guardados son más bajos', async () => {
    const weak = await hashPassword('una-contraseña', FAST);
    expect(needsRehash(weak)).toBe(true);
    expect(needsRehash(weak, FAST)).toBe(false);
    expect(needsRehash('!')).toBe(true);
    expect(DEFAULT_SCRYPT_PARAMS).toEqual({ log2N: 17, r: 8, p: 1 });
  });

  it('el hash de relleno es estable y no verifica contraseñas comunes', async () => {
    const dummy = await dummyPasswordHash();
    expect(await dummyPasswordHash()).toBe(dummy);
    await expect(verifyPassword('', dummy)).resolves.toBe(false);
  });
});

describe('isAcceptablePassword', () => {
  it('pide entre 10 y 128 caracteres, sin reglas de composición', () => {
    expect(isAcceptablePassword('123456789')).toBe(false);
    expect(isAcceptablePassword('1234567890')).toBe(true);
    expect(isAcceptablePassword('solo minúsculas y espacios')).toBe(true);
    expect(isAcceptablePassword('a'.repeat(128))).toBe(true);
    expect(isAcceptablePassword('a'.repeat(129))).toBe(false);
    expect(isAcceptablePassword(undefined)).toBe(false);
    expect(isAcceptablePassword(1234567890)).toBe(false);
  });
});
