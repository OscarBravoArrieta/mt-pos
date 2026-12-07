import { randomBytes } from 'node:crypto';
import {
  ConnectionCipher,
  connectionCipherFromEnv,
  type ConnectionSecretContext,
  ConnectionSecretError,
} from './connection-cipher';

// Cadena de ejemplo, no real.
const URL_SAMPLE =
  'postgresql://user:secret@ep-ejemplo-pooler.example.neon.tech/neondb?sslmode=verify-full';
const TENANT = '0190b6a1-0000-7000-8000-000000000001';
const POOLED: ConnectionSecretContext = { tenantId: TENANT, kind: 'pooled' };

const sequentialKey = () => Uint8Array.from({ length: 32 }, (_, i) => i);
const sequentialIv = () => Uint8Array.from({ length: 12 }, (_, i) => i);

function cipherWith(
  keys: Record<string, Uint8Array>,
  activeKeyId: string,
): ConnectionCipher {
  return new ConnectionCipher({
    keys: new Map(Object.entries(keys)),
    activeKeyId,
  });
}

function errorOf(run: () => unknown): ConnectionSecretError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ConnectionSecretError);
    return error as ConnectionSecretError;
  }
  throw new Error('Se esperaba un ConnectionSecretError');
}

describe('ConnectionCipher', () => {
  const k1 = randomBytes(32);
  const k2 = randomBytes(32);

  it('vector fijo: el formato y los datos autenticados no cambian sin querer', () => {
    // Calculado aparte con node:crypto: AES-256-GCM, llave 00..1f, IV 00..0b,
    // AAD "v1|<tenant>|pooled".
    const cipher = new ConnectionCipher({
      keys: new Map([['k1', sequentialKey()]]),
      activeKeyId: 'k1',
      randomIv: sequentialIv,
    });
    const expected =
      'v1:k1:AAECAwQFBgcICQoL:EQ99CTB2VzNGbf-hEWaEiA:N22lb6KXp2j8La2knpwLCPHs9FGTCToIeAKVqHgDZd9xfMHR36599BHWUYjw5kVIgjxO4z-5zfRL8klxN42QgZ5YpEWgokoMczDPU5nqfIFe8-QEAw8_';
    expect(cipher.encrypt(URL_SAMPLE, POOLED)).toBe(expected);
    expect(cipher.decrypt(expected, POOLED)).toBe(URL_SAMPLE);
  });

  it('cifra y descifra, sin dejar la cadena a la vista', () => {
    const cipher = cipherWith({ k1 }, 'k1');
    const stored = cipher.encrypt(URL_SAMPLE, POOLED);
    expect(stored).toMatch(/^v1:k1:[\w-]+:[\w-]+:[\w-]+$/);
    expect(stored).not.toContain('secret');
    expect(stored).not.toContain('neon.tech');
    expect(cipher.decrypt(stored, POOLED)).toBe(URL_SAMPLE);
  });

  it('cada cifrado usa un IV nuevo', () => {
    const cipher = cipherWith({ k1 }, 'k1');
    const a = cipher.encrypt(URL_SAMPLE, POOLED);
    const b = cipher.encrypt(URL_SAMPLE, POOLED);
    expect(a).not.toBe(b);
    expect(a.split(':')[2]).not.toBe(b.split(':')[2]);
  });

  it('una cadena copiada a otro tenant o a otro tipo no descifra', () => {
    const cipher = cipherWith({ k1 }, 'k1');
    const stored = cipher.encrypt(URL_SAMPLE, POOLED);
    expect(
      errorOf(() =>
        cipher.decrypt(stored, { tenantId: 'otro-tenant', kind: 'pooled' }),
      ).code,
    ).toBe('DECRYPT_FAILED');
    expect(
      errorOf(() =>
        cipher.decrypt(stored, { tenantId: TENANT, kind: 'direct' }),
      ).code,
    ).toBe('DECRYPT_FAILED');
  });

  it('detecta cualquier alteración del cifrado, del tag o del IV', () => {
    const cipher = cipherWith({ k1 }, 'k1');
    const stored = cipher.encrypt(URL_SAMPLE, POOLED);
    const parts = stored.split(':');
    for (const index of [2, 3, 4]) {
      const bytes = Buffer.from(parts[index], 'base64url');
      bytes[0] ^= 0x01;
      const tampered = [...parts];
      tampered[index] = bytes.toString('base64url');
      expect(
        errorOf(() => cipher.decrypt(tampered.join(':'), POOLED)).code,
      ).toBe('DECRYPT_FAILED');
    }
  });

  it('con la llave equivocada no descifra', () => {
    const stored = cipherWith({ k1 }, 'k1').encrypt(URL_SAMPLE, POOLED);
    const impostor = cipherWith({ k1: k2 }, 'k1');
    expect(errorOf(() => impostor.decrypt(stored, POOLED)).code).toBe(
      'DECRYPT_FAILED',
    );
  });

  it('rota: la llave nueva cifra y la vieja sigue descifrando', () => {
    const old = cipherWith({ k1 }, 'k1');
    const stored = old.encrypt(URL_SAMPLE, POOLED);
    const both = cipherWith({ k1, k2 }, 'k2');
    expect(both.decrypt(stored, POOLED)).toBe(URL_SAMPLE);
    expect(both.needsRotation(stored)).toBe(true);
    const rotated = both.rotate(stored, POOLED);
    expect(rotated.startsWith('v1:k2:')).toBe(true);
    expect(both.needsRotation(rotated)).toBe(false);
    // Retirada la llave vieja, la cadena rotada sigue funcionando.
    expect(cipherWith({ k2 }, 'k2').decrypt(rotated, POOLED)).toBe(URL_SAMPLE);
    expect(
      errorOf(() => cipherWith({ k2 }, 'k2').decrypt(stored, POOLED)).code,
    ).toBe('UNKNOWN_KEY');
  });

  it('rechaza cadenas sin el formato, sin repetir su contenido', () => {
    const cipher = cipherWith({ k1 }, 'k1');
    const good = cipher.encrypt(URL_SAMPLE, POOLED).split(':');
    const malformed = [
      URL_SAMPLE, // una cadena en claro guardada por error
      '',
      'v2:' + good.slice(1).join(':'),
      good.slice(0, 4).join(':'),
      [...good, 'extra'].join(':'),
      [good[0], good[1], 'AAAA', good[3], good[4]].join(':'), // IV corto
      [good[0], good[1], good[2], 'AAAA', good[4]].join(':'), // tag corto
      [good[0], good[1], good[2], good[3], ''].join(':'),
      [good[0], 'llave mala', good[2], good[3], good[4]].join(':'),
      [good[0], good[1], good[2], good[3], 'no+base64/'].join(':'),
    ];
    for (const value of malformed) {
      const error = errorOf(() => cipher.decrypt(value, POOLED));
      expect(error.code).toBe('MALFORMED');
      expect(error.message).not.toContain('secret');
    }
  });

  it('los mensajes de error no incluyen la cadena ni la llave', () => {
    const cipher = cipherWith({ k1 }, 'k1');
    const stored = cipher.encrypt(URL_SAMPLE, POOLED);
    const error = errorOf(() =>
      cipher.decrypt(stored, { tenantId: TENANT, kind: 'direct' }),
    );
    expect(error.message).not.toContain(stored);
    expect(error.message).not.toContain(k1.toString('base64'));
    expect(error.message).not.toContain('secret');
  });

  it('valida las llaves al construirse', () => {
    const cases: [Record<string, Uint8Array>, string][] = [
      [{}, 'k1'],
      [{ k1: randomBytes(16) }, 'k1'], // AES-128: no
      [{ k1: randomBytes(33) }, 'k1'],
      [{ 'k 1': k1 }, 'k 1'],
      [{ k1 }, 'k2'], // la activa no está
    ];
    for (const [keys, active] of cases) {
      expect(errorOf(() => cipherWith(keys, active)).code).toBe('INVALID_KEYS');
    }
  });

  it('rechaza un contexto incompleto', () => {
    const cipher = cipherWith({ k1 }, 'k1');
    expect(
      errorOf(() =>
        cipher.encrypt(URL_SAMPLE, { tenantId: '', kind: 'pooled' }),
      ).code,
    ).toBe('MALFORMED');
    expect(
      errorOf(() =>
        cipher.encrypt(URL_SAMPLE, {
          tenantId: TENANT,
          kind: 'other' as 'pooled',
        }),
      ).code,
    ).toBe('MALFORMED');
  });
});

describe('connectionCipherFromEnv', () => {
  const key1 = randomBytes(32).toString('base64');
  const key2 = randomBytes(32).toString('base64');

  it('lee varias llaves y la activa', () => {
    const cipher = connectionCipherFromEnv({
      TENANT_SECRETS_KEYS: ` k2026a:${key1} , k2026b:${key2} `,
      TENANT_SECRETS_ACTIVE_KEY: 'k2026b',
    });
    expect(cipher.activeKeyId).toBe('k2026b');
    const stored = cipher.encrypt(URL_SAMPLE, POOLED);
    expect(stored.startsWith('v1:k2026b:')).toBe(true);
  });

  it('detiene el arranque si faltan o están mal, sin mostrar la llave', () => {
    const cases: Record<string, string | undefined>[] = [
      {},
      { TENANT_SECRETS_KEYS: `k1:${key1}` },
      { TENANT_SECRETS_KEYS: key1, TENANT_SECRETS_ACTIVE_KEY: 'k1' },
      {
        TENANT_SECRETS_KEYS: `k1:no-es-base64!`,
        TENANT_SECRETS_ACTIVE_KEY: 'k1',
      },
      {
        TENANT_SECRETS_KEYS: `k1:${key1},k1:${key2}`,
        TENANT_SECRETS_ACTIVE_KEY: 'k1',
      },
      {
        TENANT_SECRETS_KEYS: `k1:${randomBytes(16).toString('base64')}`,
        TENANT_SECRETS_ACTIVE_KEY: 'k1',
      },
      { TENANT_SECRETS_KEYS: `k1:${key1}`, TENANT_SECRETS_ACTIVE_KEY: 'k9' },
    ];
    for (const env of cases) {
      const error = errorOf(() => connectionCipherFromEnv(env));
      expect(error.code).toBe('INVALID_KEYS');
      expect(error.message).not.toContain(key1);
      expect(error.message).not.toContain(key2);
    }
  });
});
