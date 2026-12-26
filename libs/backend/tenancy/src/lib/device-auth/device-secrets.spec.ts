import {
  generateDeviceSecret,
  generatePairingCode,
  hashSecret,
  normalizePairingCode,
  secretMatches,
} from './device-secrets';

describe('secreto del dispositivo', () => {
  it('tiene 32 bytes en base64url y no se repite', () => {
    const a = generateDeviceSecret();
    const b = generateDeviceSecret();
    expect(Buffer.from(a, 'base64url')).toHaveLength(32);
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
  });

  it('se guarda como SHA-256 en hexadecimal', () => {
    // Vector conocido de SHA-256.
    expect(hashSecret('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('compara contra el hash: acepta el propio y rechaza otro', () => {
    const secret = generateDeviceSecret();
    const stored = hashSecret(secret);
    expect(secretMatches(secret, stored)).toBe(true);
    expect(secretMatches(generateDeviceSecret(), stored)).toBe(false);
    expect(secretMatches(secret, 'no-es-hex')).toBe(false);
    expect(secretMatches(secret, '')).toBe(false);
  });
});

describe('código de emparejamiento', () => {
  it('tiene la forma XXXX-XXXX en Crockford base32', () => {
    for (let i = 0; i < 200; i++) {
      expect(generatePairingCode()).toMatch(
        /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/,
      );
    }
  });

  it('normaliza lo que escribe el cajero', () => {
    expect(normalizePairingCode('k7qm-3xpd')).toBe('K7QM3XPD');
    expect(normalizePairingCode(' K7QM 3XPD ')).toBe('K7QM3XPD');
    // O → 0, I y L → 1.
    expect(normalizePairingCode('OIL0-1234')).toBe('01101234');
  });

  it('el código emitido y su versión normalizada dan el mismo hash', () => {
    const code = generatePairingCode();
    const typed = code.toLowerCase().replace('-', ' ');
    expect(hashSecret(normalizePairingCode(typed) as string)).toBe(
      hashSecret(normalizePairingCode(code) as string),
    );
  });

  it('rechaza lo que no puede ser un código', () => {
    expect(normalizePairingCode('K7QM-3XP')).toBeNull();
    expect(normalizePairingCode('K7QM-3XPDA')).toBeNull();
    expect(normalizePairingCode('K7QM-3XPU')).toBeNull(); // U no existe
    expect(normalizePairingCode('')).toBeNull();
    expect(normalizePairingCode(undefined as unknown as string)).toBeNull();
  });
});
