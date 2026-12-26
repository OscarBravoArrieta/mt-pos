/**
 * Contraseñas de `PlatformUser` con scrypt de `node:crypto`, sin dependencias
 * (decidido el 11 dic 2026, docs/arquitectura.md §5).
 *
 *   scrypt$<log2 N>$<r>$<p>$<sal base64url>$<hash base64url>
 *
 * Parámetros de OWASP (Password Storage Cheat Sheet): N = 2^17, r = 8, p = 1,
 * sal de 16 bytes y hash de 32. Quedan en el valor guardado: si se suben, las
 * contraseñas viejas siguen verificando y `needsRehash` avisa para rehacerlas
 * en el siguiente ingreso.
 */
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '@mt-pos/shared-contracts';

export interface ScryptParams {
  readonly log2N: number;
  readonly r: number;
  readonly p: number;
}

export const DEFAULT_SCRYPT_PARAMS: ScryptParams = { log2N: 17, r: 8, p: 1 };

const SALT_BYTES = 16;
const KEY_BYTES = 32;
const PREFIX = 'scrypt';

/** Política de contraseñas (NIST SP 800-63B: largo, no composición). */
export function isAcceptablePassword(password: unknown): password is string {
  return (
    typeof password === 'string' &&
    [...password].length >= PASSWORD_MIN_LENGTH &&
    password.length <= PASSWORD_MAX_LENGTH
  );
}

function derive(
  password: string,
  salt: Buffer,
  { log2N, r, p }: ScryptParams,
): Promise<Buffer> {
  const N = 2 ** log2N;
  return new Promise((resolve, reject) =>
    scrypt(
      password.normalize('NFC'),
      salt,
      KEY_BYTES,
      // Memoria de scrypt: 128 · N · r bytes, con margen.
      { N, r, p, maxmem: 256 * N * r },
      (error, key) => (error ? reject(error) : resolve(key)),
    ),
  );
}

export async function hashPassword(
  password: string,
  params: ScryptParams = DEFAULT_SCRYPT_PARAMS,
): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt, params);
  return [
    PREFIX,
    params.log2N,
    params.r,
    params.p,
    salt.toString('base64url'),
    key.toString('base64url'),
  ].join('$');
}

interface Parsed {
  readonly params: ScryptParams;
  readonly salt: Buffer;
  readonly key: Buffer;
}

function parse(stored: string): Parsed | null {
  const parts = typeof stored === 'string' ? stored.split('$') : [];
  if (parts.length !== 6 || parts[0] !== PREFIX) return null;
  const [log2N, r, p] = parts.slice(1, 4).map(Number);
  const valid = (n: number, max: number) =>
    Number.isInteger(n) && n >= 1 && n <= max;
  if (!valid(log2N, 20) || !valid(r, 32) || !valid(p, 16)) return null;
  const salt = Buffer.from(parts[4], 'base64url');
  const key = Buffer.from(parts[5], 'base64url');
  if (salt.byteLength < SALT_BYTES || key.byteLength !== KEY_BYTES) return null;
  return { params: { log2N, r, p }, salt, key };
}

/**
 * `false` si no coincide o si lo guardado no es un hash (p. ej. `!` de un
 * usuario invitado que aún no activa su cuenta, o nada si el correo no
 * existe). En esos casos calcula scrypt igual contra el hash de relleno: el
 * tiempo de respuesta no revela qué correos tienen cuenta ni cuáles tienen
 * una invitación pendiente.
 */
export async function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  const parsed = parse(stored);
  const usable = parsed !== null && typeof password === 'string';
  const target = usable ? parsed : parse(await dummyPasswordHash());
  if (!target) throw new Error('El hash de relleno no es válido');
  const key = await derive(
    typeof password === 'string' ? password : '',
    target.salt,
    target.params,
  );
  return usable && timingSafeEqual(key, target.key);
}

export function needsRehash(
  stored: string,
  params: ScryptParams = DEFAULT_SCRYPT_PARAMS,
): boolean {
  const parsed = parse(stored);
  return (
    !parsed ||
    parsed.params.log2N < params.log2N ||
    parsed.params.r < params.r ||
    parsed.params.p < params.p
  );
}

let dummy: Promise<string> | null = null;

/**
 * Hash de relleno: `verifyPassword` lo usa cuando no hay un hash utilizable,
 * para que el tiempo de respuesta no revele qué correos tienen cuenta.
 */
export function dummyPasswordHash(): Promise<string> {
  dummy ??= hashPassword(randomBytes(16).toString('base64url'));
  return dummy;
}

/** `true` si lo guardado es un hash utilizable (no el `!` de un invitado). */
export function isPasswordHash(stored: string): boolean {
  return parse(stored) !== null;
}
