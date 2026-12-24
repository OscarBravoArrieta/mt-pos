/**
 * Login de personas en app-admin (docs/arquitectura.md §5, «Login de
 * app-admin», decidido el 11 dic 2026).
 *
 * - Contraseña con scrypt (`password.ts`). Correo inexistente, contraseña
 *   errada y cuenta sin activar responden igual y tardan lo mismo.
 * - Token de acceso: JWT de 15 minutos para un comercio (`signUser`).
 * - Refresh token: 32 bytes opacos; se guarda su SHA-256. Rota en cada uso.
 *   Si llega uno ya rotado cuyo sucesor ya se usó (copia robada), se revoca
 *   toda la sesión. Excepciones:
 *   - Dos pestañas que refrescan a la vez (el segundo llega dentro de
 *     `ROTATION_GRACE_MS`) reciben `INVALID_SESSION` sin revocar: el navegador
 *     ya tiene la cookie nueva y reintenta.
 *   - Respuesta perdida: si nadie usó el sucesor, se anula y se emite otro
 *     desde el token presentado, solo si este se rotó hace menos de
 *     `RECOVERY_WINDOW_MS`. Presentar después el anulado revoca todo.
 * - Con «mantener la sesión», 30 días renovables; si no, 12 horas desde el
 *   ingreso, sin renovar.
 */
import { randomBytes } from 'node:crypto';
import { newId } from '@mt-pos/shared-domain';
import type {
  AuthSession,
  SessionTenant,
  SessionUser,
  UserAuthErrorCode,
} from '@mt-pos/shared-contracts';
import type { TenantStatus } from '../../generated/control-plane/client';
import type { AccessTokenSigner } from '../access-token';
import { hashSecret } from '../device-auth/device-secrets';
import {
  hashPassword,
  isAcceptablePassword,
  needsRehash,
  verifyPassword,
} from './password';
import type {
  MembershipRecord,
  NewRefreshToken,
  PlatformUserRecord,
  RefreshTokenRecord,
  UserRegistry,
} from './user-registry';

export const PERSISTENT_SESSION_MS = 30 * 24 * 60 * 60 * 1000;
export const BROWSER_SESSION_MS = 12 * 60 * 60 * 1000;
/** Margen para dos refrescos simultáneos del mismo navegador. */
export const ROTATION_GRACE_MS = 15_000;
/**
 * Hasta cuándo un token ya rotado puede recuperar una respuesta perdida
 * (desde su última rotación o recuperación). Pasado esto, presentarlo revoca
 * la sesión: si no, una copia de un token rotado entraría mientras el dueño
 * no use su sucesor (días, con la sesión de 30 días). Una respuesta perdida
 * se reintenta en segundos o al volver a abrir app-admin.
 */
export const RECOVERY_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Comercios a los que se puede entrar desde app-admin. */
const ADMIN_STATUSES: readonly TenantStatus[] = ['ACTIVE', 'SUSPENDED'];

/**
 * Error hacia el navegador: `code` es lo único que le llega; `reason` queda
 * en el log del servidor, sin contraseñas ni tokens.
 */
export class UserAuthError extends Error {
  override readonly name = 'UserAuthError';
  constructor(
    readonly code: UserAuthErrorCode,
    readonly reason: string,
  ) {
    super(reason);
  }
}

/** Refresh token nuevo, para que el controlador lo ponga en la cookie. */
export interface IssuedRefreshToken {
  readonly token: string;
  readonly expiresAt: Date;
  /** `false`: cookie de sesión (sin `Max-Age`). */
  readonly persistent: boolean;
}

export interface AuthResult {
  readonly session: AuthSession;
  readonly refresh: IssuedRefreshToken;
}

export class UserAuthService {
  constructor(
    private readonly registry: UserRegistry,
    private readonly signer: AccessTokenSigner,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async login(request: {
    readonly email: string;
    readonly password: string;
    readonly keepLoggedIn: boolean;
  }): Promise<AuthResult> {
    const user =
      typeof request.email === 'string'
        ? await this.registry.findUserByEmail(request.email)
        : null;
    // Sin cuenta o sin activar, verifyPassword calcula igual: mismo tiempo.
    const valid = await verifyPassword(
      request.password,
      user?.passwordHash ?? '',
    );
    if (!user || !valid) {
      throw new UserAuthError(
        'INVALID_CREDENTIALS',
        user ? `Contraseña errada (${user.id})` : 'Correo sin cuenta',
      );
    }
    const now = this.clock();
    if (needsRehash(user.passwordHash)) {
      await this.registry.updatePasswordHash(
        user.id,
        await hashPassword(request.password),
      );
    }
    const memberships = await this.allowedMemberships(user.id);
    if (memberships.length === 0) {
      throw new UserAuthError(
        'NO_TENANT_ACCESS',
        `Sin comercios activos (${user.id})`,
      );
    }
    await this.registry.recordLogin(user.id, now);
    const persistent = request.keepLoggedIn === true;
    const chosen = memberships.length === 1 ? memberships[0] : null;
    const refresh = await this.newRefreshToken({
      userId: user.id,
      familyId: newId(),
      tenantId: chosen?.tenantId ?? null,
      persistent,
      expiresAt: new Date(
        now.getTime() +
          (persistent ? PERSISTENT_SESSION_MS : BROWSER_SESSION_MS),
      ),
    });
    await this.registry.createRefreshToken(refresh.record);
    return {
      session: await this.session(user, memberships, chosen, now),
      refresh: refresh.issued,
    };
  }

  /**
   * ¿La contraseña es la de esta persona? Para acciones sensibles con la
   * sesión ya abierta (p. ej. poner el PIN de la caja). Siempre verifica un
   * hash, aunque la persona no exista: mismo tiempo.
   */
  async confirmPassword(
    platformUserId: string,
    password: string,
  ): Promise<boolean> {
    const user = await this.registry.findUser(platformUserId);
    const valid = await verifyPassword(password, user?.passwordHash ?? '');
    return Boolean(user) && valid;
  }

  /** Rota el refresh token y entrega un token de acceso nuevo. */
  refresh(refreshToken: string): Promise<AuthResult> {
    return this.rotate(refreshToken, (current) => current.tenantId);
  }

  /** Elige el comercio (o cambia de comercio) con la misma sesión. */
  selectTenant(refreshToken: string, tenantId: string): Promise<AuthResult> {
    return this.rotate(refreshToken, () => tenantId);
  }

  /** Cierra la sesión: revoca la familia del refresh token. Idempotente. */
  async logout(refreshToken: string | undefined): Promise<void> {
    if (typeof refreshToken !== 'string' || refreshToken.length === 0) return;
    const record = await this.registry.findRefreshToken(
      hashSecret(refreshToken),
    );
    if (record) await this.registry.revokeFamily(record.familyId, this.clock());
  }

  /** Fija la contraseña con el enlace de `invite-user`. */
  async activate(token: string, password: string): Promise<void> {
    if (!isAcceptablePassword(password)) {
      throw new UserAuthError('WEAK_PASSWORD', 'Contraseña fuera de política');
    }
    const now = this.clock();
    const activation =
      typeof token === 'string' && token.length > 0
        ? await this.registry.findActivation(hashSecret(token))
        : null;
    if (
      !activation ||
      activation.usedAt !== null ||
      activation.expiresAt <= now
    ) {
      throw new UserAuthError('ACTIVATION_INVALID', 'Enlace inválido');
    }
    const completed = await this.registry.completeActivation(
      activation.id,
      activation.userId,
      await hashPassword(password),
      now,
    );
    if (!completed) {
      throw new UserAuthError('ACTIVATION_INVALID', 'Enlace ya usado');
    }
  }

  private async rotate(
    refreshToken: string,
    tenantFor: (current: RefreshTokenRecord) => string | null,
  ): Promise<AuthResult> {
    const now = this.clock();
    const { current, reissue } = await this.validRefresh(refreshToken, now);
    const user = await this.registry.findUser(current.userId);
    if (!user) {
      throw new UserAuthError('INVALID_SESSION', 'La persona ya no existe');
    }
    const memberships = await this.allowedMemberships(user.id);
    const tenantId = tenantFor(current);
    const chosen =
      tenantId === null
        ? null
        : (memberships.find((m) => m.tenantId === tenantId) ?? null);
    if (tenantId !== null && !chosen) {
      // Perdió el acceso a ese comercio (o pidió uno ajeno).
      throw new UserAuthError(
        'NO_TENANT_ACCESS',
        `Sin acceso al comercio ${tenantId} (${user.id})`,
      );
    }
    const next = await this.newRefreshToken({
      userId: user.id,
      familyId: current.familyId,
      tenantId: chosen?.tenantId ?? null,
      persistent: current.persistent,
      // Persistente: 30 días desde el último uso. De navegador: el límite del
      // ingreso, sin renovar.
      expiresAt: current.persistent
        ? new Date(now.getTime() + PERSISTENT_SESSION_MS)
        : current.expiresAt,
    });
    const rotated = reissue
      ? await this.registry.reissueRefreshToken(
          reissue.presentedId,
          current.id,
          next.record,
          now,
        )
      : await this.registry.rotateRefreshToken(current.id, next.record, now);
    if (!rotated) {
      // Otra petición lo rotó entre la lectura y ahora (dos pestañas).
      throw new UserAuthError('INVALID_SESSION', 'Rotación concurrente');
    }
    return {
      session: await this.session(user, memberships, chosen, now),
      refresh: next.issued,
    };
  }

  /**
   * El token con el que se sigue la sesión. Si llega uno ya rotado cuyo
   * sucesor nadie ha usado, la respuesta de la rotación se perdió: se sigue
   * desde ese sucesor y `reissue` dice qué token se presentó.
   */
  private async validRefresh(
    refreshToken: string,
    now: Date,
  ): Promise<{
    readonly current: RefreshTokenRecord;
    readonly reissue: { readonly presentedId: string } | null;
  }> {
    if (typeof refreshToken !== 'string' || refreshToken.length === 0) {
      throw new UserAuthError('INVALID_SESSION', 'Sin refresh token');
    }
    const record = await this.registry.findRefreshToken(
      hashSecret(refreshToken),
    );
    if (!record) {
      throw new UserAuthError('INVALID_SESSION', 'Refresh token desconocido');
    }
    if (record.revokedAt !== null) {
      const recentlyRotated =
        record.replacedById !== null &&
        now.getTime() - record.revokedAt.getTime() < ROTATION_GRACE_MS;
      if (recentlyRotated) {
        // Otra pestaña lo acaba de rotar: el navegador ya tiene la cookie nueva.
        throw new UserAuthError(
          'INVALID_SESSION',
          'Refresh token recién rotado',
        );
      }
      const successor =
        record.replacedById === null
          ? null
          : await this.registry.findRefreshTokenById(record.replacedById);
      const withinRecoveryWindow =
        now.getTime() - record.revokedAt.getTime() < RECOVERY_WINDOW_MS;
      if (
        withinRecoveryWindow &&
        successor !== null &&
        successor.familyId === record.familyId &&
        successor.revokedAt === null &&
        successor.expiresAt > now
      ) {
        // Nadie usó el sucesor: la respuesta que lo llevaba no llegó.
        return { current: successor, reissue: { presentedId: record.id } };
      }
      // Reutilización de un token cuyo sucesor ya se usó, de uno anulado o
      // revocado, o de uno rotado hace más de `RECOVERY_WINDOW_MS`: hay dos
      // copias de la sesión (posible robo).
      await this.registry.revokeFamily(record.familyId, now);
      throw new UserAuthError(
        'INVALID_SESSION',
        `Reutilización de refresh token; sesión ${record.familyId} revocada`,
      );
    }
    if (record.expiresAt <= now) {
      throw new UserAuthError('INVALID_SESSION', 'Refresh token vencido');
    }
    return { current: record, reissue: null };
  }

  private async allowedMemberships(
    userId: string,
  ): Promise<readonly MembershipRecord[]> {
    const all = await this.registry.memberships(userId);
    return all.filter((m) => ADMIN_STATUSES.includes(m.tenantStatus));
  }

  private async session(
    user: PlatformUserRecord,
    memberships: readonly MembershipRecord[],
    chosen: MembershipRecord | null,
    now: Date,
  ): Promise<AuthSession> {
    const sessionUser: SessionUser = { name: user.name, email: user.email };
    if (!chosen) {
      return {
        status: 'choose-tenant',
        user: sessionUser,
        tenants: memberships.map(toSessionTenant),
      };
    }
    const signed = await this.signer.signUser(
      {
        tenantId: chosen.tenantId,
        userId: chosen.tenantUserId,
        platformUserId: user.id,
      },
      now,
    );
    return {
      status: 'signed-in',
      user: sessionUser,
      tenant: toSessionTenant(chosen),
      accessToken: signed.token,
      expiresAt: signed.expiresAt.toISOString(),
    };
  }

  private async newRefreshToken(
    data: Omit<NewRefreshToken, 'id' | 'tokenHash'>,
  ): Promise<{ record: NewRefreshToken; issued: IssuedRefreshToken }> {
    const token = randomBytes(32).toString('base64url');
    return {
      record: { ...data, id: newId(), tokenHash: hashSecret(token) },
      issued: {
        token,
        expiresAt: data.expiresAt,
        persistent: data.persistent,
      },
    };
  }
}

function toSessionTenant(m: MembershipRecord): SessionTenant {
  return {
    id: m.tenantId,
    name: m.tenantName,
    suspended: m.tenantStatus === 'SUSPENDED',
  };
}
