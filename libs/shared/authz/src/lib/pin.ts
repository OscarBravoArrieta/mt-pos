/**
 * PIN de la caja (docs/arquitectura.md §5, «Usuarios con PIN en la caja»,
 * decidido el 14 dic 2026). La persona lo pone en app-admin; viaja a la caja
 * por syncPull y la caja lo verifica sin red.
 *
 *   scrypt$<log2 N>$<r>$<p>$<sal base64url>$<hash base64url>
 *
 * Mismo formato que las contraseñas (libs/backend/tenancy, password.ts), pero
 * con scrypt en JavaScript puro (`@noble/hashes`): la caja Android no tiene
 * `node:crypto`, y backend y caja deben dar el mismo resultado.
 *
 * Límite asumido: quien se lleve la base y la llave de la caja puede probar
 * todos los PIN fuera de línea. Las defensas son la base cifrada, un hash
 * lento, 6 dígitos y el bloqueo por intentos en la caja.
 */
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { randomBytes } from '@noble/hashes/utils.js';

export const PIN_LENGTH = 6;

export interface PinHashParams {
  readonly log2N: number;
  readonly r: number;
  readonly p: number;
}

/** N = 2^15: unos 170 ms en un PC (medido el 14 dic 2026, JS puro). */
export const DEFAULT_PIN_HASH_PARAMS: PinHashParams = { log2N: 15, r: 8, p: 1 };

const SALT_BYTES = 16;
const KEY_BYTES = 32;
const PREFIX = 'scrypt';

export type PinProblem = 'FORMAT' | 'TRIVIAL';

/**
 * ¿Sirve como PIN? Exactamente 6 dígitos y no trivial: todos iguales, una
 * escalera (123456, 987654) o un patrón corto repetido (121212, 123123).
 */
export function pinProblem(pin: unknown): PinProblem | null {
  if (
    typeof pin !== 'string' ||
    !new RegExp(`^\\d{${PIN_LENGTH}}$`).test(pin)
  ) {
    return 'FORMAT';
  }
  const d = [...pin].map(Number);
  const steps = d.slice(1).map((x, i) => x - d[i]);
  if (steps.every((s) => s === steps[0]) && Math.abs(steps[0]) <= 1) {
    return 'TRIVIAL';
  }
  for (const period of [2, 3]) {
    if (pin === pin.slice(0, period).repeat(PIN_LENGTH / period)) {
      return 'TRIVIAL';
    }
  }
  return null;
}

// base64url sin relleno, a mano: la librería corre sin las APIs del
// navegador (btoa/atob) ni Buffer de Node.
const ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function toBase64Url(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n =
      (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    const chars = Math.min(4, Math.ceil(((bytes.length - i) * 8) / 6));
    for (let j = 0; j < chars; j++) out += ALPHABET[(n >> (18 - 6 * j)) & 63];
  }
  return out;
}

function fromBase64Url(text: string): Uint8Array | null {
  if (!/^[\w-]*$/.test(text) || text.length % 4 === 1) return null;
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const c of text) {
    buffer = (buffer << 6) | ALPHABET.indexOf(c);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 255);
    }
  }
  return Uint8Array.from(out);
}

function derive(
  pin: string,
  salt: Uint8Array,
  { log2N, r, p }: PinHashParams,
): Promise<Uint8Array> {
  return scryptAsync(pin, salt, { N: 2 ** log2N, r, p, dkLen: KEY_BYTES });
}

/** Hash para guardar en `User.pinHash`. Valida antes con `pinProblem`. */
export async function hashPin(
  pin: string,
  params: PinHashParams = DEFAULT_PIN_HASH_PARAMS,
): Promise<string> {
  if (pinProblem(pin)) throw new Error('PIN inválido');
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(pin, salt, params);
  return [
    PREFIX,
    params.log2N,
    params.r,
    params.p,
    toBase64Url(salt),
    toBase64Url(key),
  ].join('$');
}

interface Parsed {
  readonly params: PinHashParams;
  readonly salt: Uint8Array;
  readonly key: Uint8Array;
}

function parse(stored: unknown): Parsed | null {
  const parts = typeof stored === 'string' ? stored.split('$') : [];
  if (parts.length !== 6 || parts[0] !== PREFIX) return null;
  const [log2N, r, p] = parts.slice(1, 4).map(Number);
  const valid = (n: number, min: number, max: number) =>
    Number.isInteger(n) && n >= min && n <= max;
  // Tope de costo: un hash manipulado no puede congelar la caja.
  if (!valid(log2N, 10, 18) || !valid(r, 1, 16) || !valid(p, 1, 4)) return null;
  const salt = fromBase64Url(parts[4]);
  const key = fromBase64Url(parts[5]);
  if (!salt || !key || salt.length < SALT_BYTES || key.length !== KEY_BYTES) {
    return null;
  }
  return { params: { log2N, r, p }, salt, key };
}

/** ¿Lo guardado es un hash de PIN utilizable? */
export function isPinHash(stored: unknown): boolean {
  return parse(stored) !== null;
}

/** `false` si no coincide o si lo guardado no es un hash de PIN. */
export async function verifyPin(
  pin: string,
  stored: unknown,
): Promise<boolean> {
  const parsed = parse(stored);
  if (!parsed || typeof pin !== 'string' || pin.length > 32) return false;
  const key = await derive(pin, parsed.salt, parsed.params);
  // Comparación en tiempo constante.
  let diff = 0;
  for (let i = 0; i < KEY_BYTES; i++) diff |= key[i] ^ parsed.key[i];
  return diff === 0;
}
