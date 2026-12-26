/**
 * Token de acceso de la caja (docs/arquitectura.md §5): JWT firmado con
 * Ed25519 (`jose`), válido 15 minutos, con `tenantId` y `deviceId`.
 *
 * Llaves desde el entorno (las pone el secret manager del hosting, regla 13):
 *
 *   DEVICE_TOKEN_KEYS=d2026a:<base64 PKCS#8 DER>,d2026b:<base64>
 *   DEVICE_TOKEN_ACTIVE_KEY=d2026b
 *
 * La activa firma y todas verifican (por `kid`), para rotar sin cortar el
 * servicio: se agrega la nueva, se activa y, pasados 15 minutos, se retira la
 * vieja. Ningún error incluye una llave ni el token.
 */
import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';
import { errors, jwtVerify, SignJWT, type JWTHeaderParameters } from 'jose';

/** Vida del token: la caja lo renueva con su secreto mientras tenga red. */
export const DEVICE_TOKEN_TTL_SECONDS = 15 * 60;

const ALGORITHM = 'EdDSA';
const ISSUER = 'mt-pos';
const AUDIENCE = 'mt-pos:sync';
/** Distingue este token de los de usuario (segunda entrega). */
const TOKEN_USE = 'device';
const CLOCK_TOLERANCE_SECONDS = 30;
const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

export interface DeviceTokenClaims {
  readonly tenantId: string;
  readonly deviceId: string;
}

export interface SignedDeviceToken {
  readonly token: string;
  readonly expiresAt: Date;
}

/** Token ausente, vencido, mal firmado o con otra audiencia: no se distingue. */
export class InvalidDeviceTokenError extends Error {
  override readonly name = 'InvalidDeviceTokenError';
}

export class DeviceTokenKeyError extends Error {
  override readonly name = 'DeviceTokenKeyError';
}

interface SigningKey {
  readonly privateKey: KeyObject;
  readonly publicKey: KeyObject;
}

export class DeviceTokenSigner {
  readonly #keys: ReadonlyMap<string, SigningKey>;
  readonly #activeKeyId: string;

  constructor(keys: ReadonlyMap<string, KeyObject>, activeKeyId: string) {
    if (keys.size === 0) throw new DeviceTokenKeyError('No hay llaves');
    const loaded = new Map<string, SigningKey>();
    for (const [id, privateKey] of keys) {
      if (!KEY_ID_PATTERN.test(id)) {
        throw new DeviceTokenKeyError(
          `Id de llave inválido: "${id}" (letras, dígitos, _ o -, máximo 32)`,
        );
      }
      if (
        privateKey.type !== 'private' ||
        privateKey.asymmetricKeyType !== 'ed25519'
      ) {
        throw new DeviceTokenKeyError(
          `La llave "${id}" debe ser una llave privada Ed25519`,
        );
      }
      loaded.set(id, { privateKey, publicKey: createPublicKey(privateKey) });
    }
    if (!loaded.has(activeKeyId)) {
      throw new DeviceTokenKeyError(
        `La llave activa "${activeKeyId}" no está entre las llaves`,
      );
    }
    this.#keys = loaded;
    this.#activeKeyId = activeKeyId;
  }

  async sign(claims: DeviceTokenClaims, now: Date): Promise<SignedDeviceToken> {
    const issuedAt = Math.floor(now.getTime() / 1000);
    const expiresAt = issuedAt + DEVICE_TOKEN_TTL_SECONDS;
    const key = this.#keys.get(this.#activeKeyId) as SigningKey;
    const token = await new SignJWT({
      tenantId: claims.tenantId,
      deviceId: claims.deviceId,
      use: TOKEN_USE,
    })
      .setProtectedHeader({
        alg: ALGORITHM,
        kid: this.#activeKeyId,
        typ: 'JWT',
      })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setSubject(claims.deviceId)
      .setIssuedAt(issuedAt)
      .setExpirationTime(expiresAt)
      .sign(key.privateKey);
    return { token, expiresAt: new Date(expiresAt * 1000) };
  }

  /** Valida firma, emisor, audiencia y vigencia. `now` solo para pruebas. */
  async verify(token: string, now?: Date): Promise<DeviceTokenClaims> {
    if (typeof token !== 'string' || token.length === 0) {
      throw new InvalidDeviceTokenError('Falta el token');
    }
    try {
      const { payload } = await jwtVerify(
        token,
        (header: JWTHeaderParameters) => {
          const key = header.kid ? this.#keys.get(header.kid) : undefined;
          if (!key) throw new InvalidDeviceTokenError('Llave desconocida');
          return key.publicKey;
        },
        {
          algorithms: [ALGORITHM],
          issuer: ISSUER,
          audience: AUDIENCE,
          clockTolerance: CLOCK_TOLERANCE_SECONDS,
          currentDate: now,
          requiredClaims: ['sub', 'exp', 'iat'],
        },
      );
      const { tenantId, deviceId, use, sub } = payload;
      if (
        use !== TOKEN_USE ||
        typeof tenantId !== 'string' ||
        typeof deviceId !== 'string' ||
        sub !== deviceId
      ) {
        throw new InvalidDeviceTokenError('El token no es de un dispositivo');
      }
      return { tenantId, deviceId };
    } catch (error) {
      if (error instanceof InvalidDeviceTokenError) throw error;
      if (error instanceof errors.JOSEError) {
        // Solo el código de jose (p. ej. ERR_JWT_EXPIRED), nunca el token.
        throw new InvalidDeviceTokenError(`Token inválido (${error.code})`);
      }
      throw error;
    }
  }
}

/** Llaves desde `DEVICE_TOKEN_KEYS` y `DEVICE_TOKEN_ACTIVE_KEY`. */
export function deviceTokenSignerFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): DeviceTokenSigner {
  const raw = env['DEVICE_TOKEN_KEYS']?.trim();
  const active = env['DEVICE_TOKEN_ACTIVE_KEY']?.trim();
  if (!raw || !active) {
    throw new DeviceTokenKeyError(
      'Faltan DEVICE_TOKEN_KEYS o DEVICE_TOKEN_ACTIVE_KEY (ver .env.example)',
    );
  }
  const keys = new Map<string, KeyObject>();
  for (const entry of raw.split(',')) {
    const separator = entry.indexOf(':');
    const id = entry.slice(0, separator).trim();
    const value = entry.slice(separator + 1).trim();
    if (separator < 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
      // No repite la entrada: contiene la llave.
      throw new DeviceTokenKeyError(
        'DEVICE_TOKEN_KEYS debe ser "id:base64,id:base64"',
      );
    }
    if (keys.has(id)) {
      throw new DeviceTokenKeyError(
        `DEVICE_TOKEN_KEYS repite la llave "${id}"`,
      );
    }
    try {
      keys.set(
        id,
        createPrivateKey({
          key: Buffer.from(value, 'base64'),
          format: 'der',
          type: 'pkcs8',
        }),
      );
    } catch {
      throw new DeviceTokenKeyError(
        `La llave "${id}" de DEVICE_TOKEN_KEYS no es PKCS#8 DER en base64`,
      );
    }
  }
  return new DeviceTokenSigner(keys, active);
}
