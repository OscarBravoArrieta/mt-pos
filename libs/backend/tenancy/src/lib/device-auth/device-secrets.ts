/**
 * Secretos de la caja y códigos de emparejamiento (docs/arquitectura.md §5).
 *
 * - Secreto del dispositivo: 32 bytes al azar en base64url. El servidor solo
 *   guarda su SHA-256: con 256 bits de entropía no hace falta un hash lento.
 * - Código de emparejamiento: 8 caracteres de Crockford base32 (40 bits),
 *   `XXXX-XXXX`, de un solo uso y válido 10 minutos. Se escribe a mano en la
 *   caja: sin I, L, O ni U, y al leerlo se corrigen las confusiones típicas.
 */
import {
  createHash,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';

const SECRET_BYTES = 32;
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LENGTH = 8;

/** Vigencia del código de emparejamiento. */
export const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;

export function generateDeviceSecret(): string {
  return randomBytes(SECRET_BYTES).toString('base64url');
}

/** SHA-256 en hexadecimal: lo que se guarda del secreto y del código. */
export function hashSecret(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** Compara el secreto con su hash guardado en tiempo constante. */
export function secretMatches(secret: string, storedHash: string): boolean {
  const actual = Buffer.from(hashSecret(secret), 'hex');
  const expected = Buffer.from(storedHash, 'hex');
  return (
    expected.byteLength === actual.byteLength &&
    timingSafeEqual(actual, expected)
  );
}

/** Código nuevo, para mostrar: `XXXX-XXXX`. */
export function generatePairingCode(): string {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  }
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/**
 * Forma canónica de lo que escribió el cajero: mayúsculas, sin espacios ni
 * guiones, O→0 e I/L→1 (Crockford). `null` si no puede ser un código.
 */
export function normalizePairingCode(input: string): string | null {
  if (typeof input !== 'string') return null;
  const code = input
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (code.length !== CODE_LENGTH) return null;
  for (const char of code) {
    if (!CODE_ALPHABET.includes(char)) return null;
  }
  return code;
}
