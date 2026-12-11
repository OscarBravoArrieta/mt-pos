/**
 * Tokens de acceso del backend (docs/arquitectura.md §5): JWT firmados con
 * Ed25519 (`jose`, `alg: EdDSA`), válidos 15 minutos. Hay dos clases, que no
 * se confunden: cada una tiene su audiencia y su `use`.
 *
 * | Clase        | `use`    | Audiencia      | Lleva                        |
 * | ------------ | -------- | -------------- | ---------------------------- |
 * | Caja         | `device` | `mt-pos:sync`  | `tenantId`, `deviceId` (sub) |
 * | Usuario      | `user`   | `mt-pos:admin` | `tenantId`, `userId`, `sub` = PlatformUser |
 *
 * Llaves desde el entorno (las pone el secret manager del hosting, regla 13):
 *
 *   ACCESS_TOKEN_KEYS=k2026a:<base64 PKCS#8 DER>,k2026b:<base64>
 *   ACCESS_TOKEN_ACTIVE_KEY=k2026b
 *
 * La activa firma y todas verifican (por `kid`), para rotar sin cortar el
 * servicio: se agrega la nueva, se activa y, pasados 15 minutos, se retira la
 * vieja. Ningún error incluye una llave ni el token.
 */
import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';
import {
  errors,
  jwtVerify,
  type JWTHeaderParameters,
  type JWTPayload,
  SignJWT,
} from 'jose';

/** Vida del token: la caja y app-admin lo renuevan antes de que venza. */
export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;

const ALGORITHM = 'EdDSA';
const ISSUER = 'mt-pos';
const CLOCK_TOLERANCE_SECONDS = 30;
const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

const DEVICE = { use: 'device', audience: 'mt-pos:sync' } as const;
const USER = { use: 'user', audience: 'mt-pos:admin' } as const;

export interface DeviceTokenClaims {
  readonly tenantId: string;
  readonly deviceId: string;
}

export interface UserTokenClaims {
  readonly tenantId: string;
  /** `User.id` en la base del tenant (`TenantMembership.tenantUserId`). */
  readonly userId: string;
  /** `PlatformUser.id` en el plano de control. */
  readonly platformUserId: string;
}

export type AccessTokenClaims =
  | ({ readonly kind: 'device' } & DeviceTokenClaims)
  | ({ readonly kind: 'user' } & UserTokenClaims);

export interface SignedAccessToken {
  readonly token: string;
  readonly expiresAt: Date;
}

/** Token ausente, vencido, mal firmado o de otra clase: no se distingue. */
export class InvalidAccessTokenError extends Error {
  override readonly name = 'InvalidAccessTokenError';
}

export class AccessTokenKeyError extends Error {
  override readonly name = 'AccessTokenKeyError';
}

interface SigningKey {
  readonly privateKey: KeyObject;
  readonly publicKey: KeyObject;
}

export class AccessTokenSigner {
  readonly #keys: ReadonlyMap<string, SigningKey>;
  readonly #activeKeyId: string;

  constructor(keys: ReadonlyMap<string, KeyObject>, activeKeyId: string) {
    if (keys.size === 0) throw new AccessTokenKeyError('No hay llaves');
    const loaded = new Map<string, SigningKey>();
    for (const [id, privateKey] of keys) {
      if (!KEY_ID_PATTERN.test(id)) {
        throw new AccessTokenKeyError(
          `Id de llave inválido: "${id}" (letras, dígitos, _ o -, máximo 32)`,
        );
      }
      if (
        privateKey.type !== 'private' ||
        privateKey.asymmetricKeyType !== 'ed25519'
      ) {
        throw new AccessTokenKeyError(
          `La llave "${id}" debe ser una llave privada Ed25519`,
        );
      }
      loaded.set(id, { privateKey, publicKey: createPublicKey(privateKey) });
    }
    if (!loaded.has(activeKeyId)) {
      throw new AccessTokenKeyError(
        `La llave activa "${activeKeyId}" no está entre las llaves`,
      );
    }
    this.#keys = loaded;
    this.#activeKeyId = activeKeyId;
  }

  /** Token de la caja (audiencia del sync). */
  sign(claims: DeviceTokenClaims, now: Date): Promise<SignedAccessToken> {
    return this.signWith(
      DEVICE,
      { tenantId: claims.tenantId, deviceId: claims.deviceId },
      claims.deviceId,
      now,
    );
  }

  /** Token de una persona en app-admin, para el comercio elegido. */
  signUser(claims: UserTokenClaims, now: Date): Promise<SignedAccessToken> {
    return this.signWith(
      USER,
      { tenantId: claims.tenantId, userId: claims.userId },
      claims.platformUserId,
      now,
    );
  }

  /** Solo tokens de caja. `now` solo para pruebas. */
  async verify(token: string, now?: Date): Promise<DeviceTokenClaims> {
    const payload = await this.verifyWith(token, DEVICE, now);
    const { tenantId, deviceId, sub } = payload;
    if (
      typeof tenantId !== 'string' ||
      typeof deviceId !== 'string' ||
      sub !== deviceId
    ) {
      throw new InvalidAccessTokenError('El token no es de un dispositivo');
    }
    return { tenantId, deviceId };
  }

  /** Solo tokens de usuario. `now` solo para pruebas. */
  async verifyUser(token: string, now?: Date): Promise<UserTokenClaims> {
    const payload = await this.verifyWith(token, USER, now);
    const { tenantId, userId, sub } = payload;
    if (
      typeof tenantId !== 'string' ||
      typeof userId !== 'string' ||
      typeof sub !== 'string'
    ) {
      throw new InvalidAccessTokenError('El token no es de un usuario');
    }
    return { tenantId, userId, platformUserId: sub };
  }

  /** Cualquiera de las dos clases (lo usa el guard global). */
  async verifyAny(token: string, now?: Date): Promise<AccessTokenClaims> {
    try {
      return { kind: 'device', ...(await this.verify(token, now)) };
    } catch (error) {
      if (!(error instanceof InvalidAccessTokenError)) throw error;
      return { kind: 'user', ...(await this.verifyUser(token, now)) };
    }
  }

  private async signWith(
    kind: typeof DEVICE | typeof USER,
    claims: Record<string, string>,
    subject: string,
    now: Date,
  ): Promise<SignedAccessToken> {
    const issuedAt = Math.floor(now.getTime() / 1000);
    const expiresAt = issuedAt + ACCESS_TOKEN_TTL_SECONDS;
    const key = this.#keys.get(this.#activeKeyId) as SigningKey;
    const token = await new SignJWT({ ...claims, use: kind.use })
      .setProtectedHeader({
        alg: ALGORITHM,
        kid: this.#activeKeyId,
        typ: 'JWT',
      })
      .setIssuer(ISSUER)
      .setAudience(kind.audience)
      .setSubject(subject)
      .setIssuedAt(issuedAt)
      .setExpirationTime(expiresAt)
      .sign(key.privateKey);
    return { token, expiresAt: new Date(expiresAt * 1000) };
  }

  /** Valida firma, emisor, audiencia, vigencia y `use`. */
  private async verifyWith(
    token: string,
    kind: typeof DEVICE | typeof USER,
    now: Date | undefined,
  ): Promise<JWTPayload> {
    if (typeof token !== 'string' || token.length === 0) {
      throw new InvalidAccessTokenError('Falta el token');
    }
    try {
      const { payload } = await jwtVerify(
        token,
        (header: JWTHeaderParameters) => {
          const key = header.kid ? this.#keys.get(header.kid) : undefined;
          if (!key) throw new InvalidAccessTokenError('Llave desconocida');
          return key.publicKey;
        },
        {
          algorithms: [ALGORITHM],
          issuer: ISSUER,
          audience: kind.audience,
          clockTolerance: CLOCK_TOLERANCE_SECONDS,
          currentDate: now,
          requiredClaims: ['sub', 'exp', 'iat'],
        },
      );
      if (payload['use'] !== kind.use) {
        throw new InvalidAccessTokenError(`El token no es de ${kind.use}`);
      }
      return payload;
    } catch (error) {
      if (error instanceof InvalidAccessTokenError) throw error;
      if (error instanceof errors.JOSEError) {
        // Solo el código de jose (p. ej. ERR_JWT_EXPIRED), nunca el token.
        throw new InvalidAccessTokenError(`Token inválido (${error.code})`);
      }
      throw error;
    }
  }
}

/** Llaves desde `ACCESS_TOKEN_KEYS` y `ACCESS_TOKEN_ACTIVE_KEY`. */
export function accessTokenSignerFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): AccessTokenSigner {
  const raw = env['ACCESS_TOKEN_KEYS']?.trim();
  const active = env['ACCESS_TOKEN_ACTIVE_KEY']?.trim();
  if (!raw || !active) {
    throw new AccessTokenKeyError(
      'Faltan ACCESS_TOKEN_KEYS o ACCESS_TOKEN_ACTIVE_KEY (ver .env.example)',
    );
  }
  const keys = new Map<string, KeyObject>();
  for (const entry of raw.split(',')) {
    const separator = entry.indexOf(':');
    const id = entry.slice(0, separator).trim();
    const value = entry.slice(separator + 1).trim();
    if (separator < 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
      // No repite la entrada: contiene la llave.
      throw new AccessTokenKeyError(
        'ACCESS_TOKEN_KEYS debe ser "id:base64,id:base64"',
      );
    }
    if (keys.has(id)) {
      throw new AccessTokenKeyError(
        `ACCESS_TOKEN_KEYS repite la llave "${id}"`,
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
      throw new AccessTokenKeyError(
        `La llave "${id}" de ACCESS_TOKEN_KEYS no es PKCS#8 DER en base64`,
      );
    }
  }
  return new AccessTokenSigner(keys, active);
}
