/**
 * Cifrado de las cadenas de conexión de cada tenant (regla 13). Decisión en
 * `docs/arquitectura.md` §5.
 *
 *   v1:<idLlave>:<iv>:<tag>:<cifrado>     (iv, tag y cifrado en base64url)
 *
 * - AES-256-GCM: confidencialidad e integridad. Una cadena alterada no descifra.
 * - Datos autenticados (AAD): el tenant y el tipo de cadena. Una cadena copiada
 *   a otro tenant o de `pooled` a `direct` no descifra.
 * - Varias llaves por id: la activa cifra y todas descifran, para rotar sin
 *   cortar el servicio.
 *
 * Ningún mensaje de error incluye la cadena ni la llave.
 */
import {
  type CipherGCM,
  createCipheriv,
  createDecipheriv,
  type DecipherGCM,
  randomBytes,
} from 'node:crypto';

const VERSION = 'v1';
const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12; // recomendado para GCM (NIST SP 800-38D)
const TAG_BYTES = 16;
const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/;

/** Qué cadena del tenant es: entra en los datos autenticados. */
export type ConnectionKind = 'pooled' | 'direct';

export interface ConnectionSecretContext {
  readonly tenantId: string;
  readonly kind: ConnectionKind;
}

export type ConnectionSecretErrorCode =
  'INVALID_KEYS' | 'MALFORMED' | 'UNKNOWN_KEY' | 'DECRYPT_FAILED';

export class ConnectionSecretError extends Error {
  override readonly name = 'ConnectionSecretError';
  constructor(
    readonly code: ConnectionSecretErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface ConnectionCipherOptions {
  /** Llaves de 32 bytes por id. */
  readonly keys: ReadonlyMap<string, Uint8Array>;
  /** Id de la llave con la que se cifra. */
  readonly activeKeyId: string;
  /** Solo para pruebas con vectores conocidos. */
  readonly randomIv?: () => Uint8Array;
}

export class ConnectionCipher {
  readonly #keys: ReadonlyMap<string, Buffer>;
  readonly #activeKeyId: string;
  readonly #randomIv: () => Uint8Array;

  constructor(options: ConnectionCipherOptions) {
    if (options.keys.size === 0) {
      throw new ConnectionSecretError('INVALID_KEYS', 'No hay llaves');
    }
    const keys = new Map<string, Buffer>();
    for (const [id, key] of options.keys) {
      if (!KEY_ID_PATTERN.test(id)) {
        throw new ConnectionSecretError(
          'INVALID_KEYS',
          `Id de llave inválido: "${id}" (letras, dígitos, _ o -, máximo 32)`,
        );
      }
      if (key.byteLength !== KEY_BYTES) {
        throw new ConnectionSecretError(
          'INVALID_KEYS',
          `La llave "${id}" debe tener ${KEY_BYTES} bytes, tiene ${key.byteLength}`,
        );
      }
      keys.set(id, Buffer.from(key));
    }
    if (!keys.has(options.activeKeyId)) {
      throw new ConnectionSecretError(
        'INVALID_KEYS',
        `La llave activa "${options.activeKeyId}" no está entre las llaves`,
      );
    }
    this.#keys = keys;
    this.#activeKeyId = options.activeKeyId;
    this.#randomIv = options.randomIv ?? (() => randomBytes(IV_BYTES));
  }

  get activeKeyId(): string {
    return this.#activeKeyId;
  }

  encrypt(plaintext: string, context: ConnectionSecretContext): string {
    const iv = Buffer.from(this.#randomIv());
    if (iv.byteLength !== IV_BYTES) {
      throw new ConnectionSecretError('INVALID_KEYS', 'IV de tamaño inválido');
    }
    const cipher = createCipheriv(
      ALGORITHM,
      this.#keys.get(this.#activeKeyId) as Buffer,
      iv,
      { authTagLength: TAG_BYTES },
    ) as CipherGCM;
    cipher.setAAD(aad(context));
    const ciphertext = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
    ]);
    return [
      VERSION,
      this.#activeKeyId,
      iv.toString('base64url'),
      cipher.getAuthTag().toString('base64url'),
      ciphertext.toString('base64url'),
    ].join(':');
  }

  decrypt(stored: string, context: ConnectionSecretContext): string {
    const { keyId, iv, tag, ciphertext } = parse(stored);
    const key = this.#keys.get(keyId);
    if (!key) {
      throw new ConnectionSecretError(
        'UNKNOWN_KEY',
        `La cadena del tenant ${context.tenantId} (${context.kind}) usa la llave "${keyId}", que no está cargada`,
      );
    }
    try {
      const decipher = createDecipheriv(ALGORITHM, key, iv, {
        authTagLength: TAG_BYTES,
      }) as DecipherGCM;
      decipher.setAAD(aad(context));
      decipher.setAuthTag(tag);
      return Buffer.concat([
        decipher.update(ciphertext),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      // Llave equivocada, datos alterados o cadena de otro tenant: no se distingue.
      throw new ConnectionSecretError(
        'DECRYPT_FAILED',
        `No se pudo descifrar la cadena del tenant ${context.tenantId} (${context.kind})`,
      );
    }
  }

  /** La cadena está cifrada con una llave distinta de la activa. */
  needsRotation(stored: string): boolean {
    return parse(stored).keyId !== this.#activeKeyId;
  }

  /** Descifra con la llave que tenga y vuelve a cifrar con la activa. */
  rotate(stored: string, context: ConnectionSecretContext): string {
    return this.encrypt(this.decrypt(stored, context), context);
  }
}

function aad({ tenantId, kind }: ConnectionSecretContext): Buffer {
  if (!tenantId) {
    throw new ConnectionSecretError('MALFORMED', 'Falta el tenant');
  }
  if (kind !== 'pooled' && kind !== 'direct') {
    throw new ConnectionSecretError('MALFORMED', 'Tipo de cadena inválido');
  }
  return Buffer.from(`${VERSION}|${tenantId}|${kind}`, 'utf8');
}

function parse(stored: string): {
  keyId: string;
  iv: Buffer;
  tag: Buffer;
  ciphertext: Buffer;
} {
  const parts = typeof stored === 'string' ? stored.split(':') : [];
  const [version, keyId, iv, tag, ciphertext] = parts;
  const valid =
    parts.length === 5 &&
    version === VERSION &&
    KEY_ID_PATTERN.test(keyId) &&
    [iv, tag, ciphertext].every(
      (p) => p.length > 0 && BASE64URL_PATTERN.test(p),
    );
  const decoded = valid
    ? {
        keyId,
        iv: Buffer.from(iv, 'base64url'),
        tag: Buffer.from(tag, 'base64url'),
        ciphertext: Buffer.from(ciphertext, 'base64url'),
      }
    : null;
  if (
    !decoded ||
    decoded.iv.byteLength !== IV_BYTES ||
    decoded.tag.byteLength !== TAG_BYTES
  ) {
    // No repite el valor: podría ser una cadena en claro guardada por error.
    throw new ConnectionSecretError(
      'MALFORMED',
      `La cadena guardada no tiene el formato ${VERSION}:<idLlave>:<iv>:<tag>:<cifrado>`,
    );
  }
  return decoded;
}

/**
 * Llaves desde el entorno (las pone el secret manager del hosting):
 *
 *   TENANT_SECRETS_KEYS=k2026a:<base64 de 32 bytes>,k2026b:<base64>
 *   TENANT_SECRETS_ACTIVE_KEY=k2026b
 *
 * Generar una llave: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
 */
export function connectionCipherFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): ConnectionCipher {
  const raw = env['TENANT_SECRETS_KEYS']?.trim();
  const active = env['TENANT_SECRETS_ACTIVE_KEY']?.trim();
  if (!raw || !active) {
    throw new ConnectionSecretError(
      'INVALID_KEYS',
      'Faltan TENANT_SECRETS_KEYS o TENANT_SECRETS_ACTIVE_KEY (ver .env.example)',
    );
  }
  const keys = new Map<string, Uint8Array>();
  for (const entry of raw.split(',')) {
    const separator = entry.indexOf(':');
    const id = entry.slice(0, separator).trim();
    const value = entry.slice(separator + 1).trim();
    if (separator < 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
      // No repite la entrada: contiene la llave.
      throw new ConnectionSecretError(
        'INVALID_KEYS',
        'TENANT_SECRETS_KEYS debe ser "id:base64,id:base64"',
      );
    }
    if (keys.has(id)) {
      throw new ConnectionSecretError(
        'INVALID_KEYS',
        `TENANT_SECRETS_KEYS repite la llave "${id}"`,
      );
    }
    keys.set(id, Buffer.from(value, 'base64'));
  }
  return new ConnectionCipher({ keys, activeKeyId: active });
}
