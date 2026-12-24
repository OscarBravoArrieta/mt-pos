/**
 * Personas, comercios a los que pertenecen, refresh tokens y enlaces de
 * activación, en el plano de control. Puerto estrecho para probar
 * `UserAuthService` sin base de datos; la implementación real usa Prisma.
 */
import type {
  PrismaClient as ControlPlanePrismaClient,
  TenantStatus,
} from '../../generated/control-plane/client';

export interface PlatformUserRecord {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly passwordHash: string;
}

/** Comercio al que la persona puede entrar. */
export interface MembershipRecord {
  readonly tenantId: string;
  readonly tenantSlug: string;
  readonly tenantName: string;
  readonly tenantStatus: TenantStatus;
  /** `User.id` en la base del tenant. */
  readonly tenantUserId: string;
}

export interface RefreshTokenRecord {
  readonly id: string;
  readonly userId: string;
  readonly familyId: string;
  readonly tenantId: string | null;
  readonly persistent: boolean;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
  readonly replacedById: string | null;
}

export interface NewRefreshToken {
  readonly id: string;
  readonly userId: string;
  readonly familyId: string;
  readonly tokenHash: string;
  readonly tenantId: string | null;
  readonly persistent: boolean;
  readonly expiresAt: Date;
}

export interface ActivationRecord {
  readonly id: string;
  readonly userId: string;
  readonly expiresAt: Date;
  readonly usedAt: Date | null;
}

export abstract class UserRegistry {
  abstract findUserByEmail(email: string): Promise<PlatformUserRecord | null>;
  abstract findUser(id: string): Promise<PlatformUserRecord | null>;
  /** Membresías activas, con el estado de cada comercio. */
  abstract memberships(userId: string): Promise<readonly MembershipRecord[]>;
  abstract recordLogin(userId: string, now: Date): Promise<void>;
  abstract updatePasswordHash(userId: string, hash: string): Promise<void>;

  abstract findRefreshToken(
    tokenHash: string,
  ): Promise<RefreshTokenRecord | null>;
  abstract createRefreshToken(token: NewRefreshToken): Promise<void>;
  /**
   * Rotación atómica: marca `oldId` como reemplazado por el nuevo, solo si
   * nadie lo había rotado antes. `false` si otra petición se adelantó.
   */
  abstract rotateRefreshToken(
    oldId: string,
    next: NewRefreshToken,
    now: Date,
  ): Promise<boolean>;
  abstract findRefreshTokenById(id: string): Promise<RefreshTokenRecord | null>;
  /**
   * Recupera una respuesta perdida: `presentedId` ya se rotó a `unusedId`, que
   * nadie ha usado. Anula `unusedId` (revocado, sin sucesor) y vuelve a rotar
   * `presentedId` hacia `next`, con `revokedAt = now`: cuenta como rotado
   * ahora, así que otra pestaña que llegue con él dentro de
   * `ROTATION_GRACE_MS` recibe «recién rotado» y no anula el sucesor de esta.
   * Si alguien presenta después `unusedId`, es una copia: se revoca la
   * familia. `false` si otra petición usó o anuló `unusedId` antes.
   */
  abstract reissueRefreshToken(
    presentedId: string,
    unusedId: string,
    next: NewRefreshToken,
    now: Date,
  ): Promise<boolean>;
  abstract revokeFamily(familyId: string, now: Date): Promise<void>;
  abstract revokeAllForUser(userId: string, now: Date): Promise<void>;

  abstract findActivation(tokenHash: string): Promise<ActivationRecord | null>;
  /**
   * Fija la contraseña y gasta el enlace, todo o nada. `false` si el enlace
   * ya se había usado (dos envíos simultáneos).
   */
  abstract completeActivation(
    activationId: string,
    userId: string,
    passwordHash: string,
    now: Date,
  ): Promise<boolean>;
}

export class PrismaUserRegistry extends UserRegistry {
  constructor(private readonly controlPlane: ControlPlanePrismaClient) {
    super();
  }

  findUserByEmail(email: string): Promise<PlatformUserRecord | null> {
    return this.controlPlane.platformUser.findUnique({
      where: { email: normalizeEmail(email) },
      select: { id: true, email: true, name: true, passwordHash: true },
    });
  }

  findUser(id: string): Promise<PlatformUserRecord | null> {
    return this.controlPlane.platformUser.findUnique({
      where: { id },
      select: { id: true, email: true, name: true, passwordHash: true },
    });
  }

  async memberships(userId: string): Promise<readonly MembershipRecord[]> {
    const rows = await this.controlPlane.tenantMembership.findMany({
      where: { userId, active: true },
      select: {
        tenantUserId: true,
        tenant: {
          select: { id: true, slug: true, legalName: true, status: true },
        },
      },
      orderBy: { tenant: { legalName: 'asc' } },
    });
    return rows.map((row) => ({
      tenantId: row.tenant.id,
      tenantSlug: row.tenant.slug,
      tenantName: row.tenant.legalName,
      tenantStatus: row.tenant.status,
      tenantUserId: row.tenantUserId,
    }));
  }

  async recordLogin(userId: string, now: Date): Promise<void> {
    await this.controlPlane.platformUser.update({
      where: { id: userId },
      data: { lastLoginAt: now },
    });
  }

  async updatePasswordHash(userId: string, hash: string): Promise<void> {
    await this.controlPlane.platformUser.update({
      where: { id: userId },
      data: { passwordHash: hash },
    });
  }

  findRefreshToken(tokenHash: string): Promise<RefreshTokenRecord | null> {
    return this.findRefreshTokenWhere({ tokenHash });
  }

  findRefreshTokenById(id: string): Promise<RefreshTokenRecord | null> {
    return this.findRefreshTokenWhere({ id });
  }

  private async findRefreshTokenWhere(
    where: { tokenHash: string } | { id: string },
  ): Promise<RefreshTokenRecord | null> {
    const row = await this.controlPlane.refreshToken.findUnique({
      where,
      select: {
        id: true,
        userId: true,
        familyId: true,
        tenantId: true,
        persistent: true,
        expiresAt: true,
        revokedAt: true,
        replacedById: true,
      },
    });
    // Los tokens sin familia no son de app-admin (columna anterior al login).
    return row?.familyId ? { ...row, familyId: row.familyId } : null;
  }

  async createRefreshToken(token: NewRefreshToken): Promise<void> {
    await this.controlPlane.refreshToken.create({ data: token });
  }

  async rotateRefreshToken(
    oldId: string,
    next: NewRefreshToken,
    now: Date,
  ): Promise<boolean> {
    return this.controlPlane.$transaction(async (tx) => {
      const claimed = await tx.refreshToken.updateMany({
        where: { id: oldId, replacedById: null, revokedAt: null },
        data: { replacedById: next.id, revokedAt: now },
      });
      if (claimed.count !== 1) return false;
      await tx.refreshToken.create({ data: next });
      return true;
    });
  }

  async reissueRefreshToken(
    presentedId: string,
    unusedId: string,
    next: NewRefreshToken,
    now: Date,
  ): Promise<boolean> {
    try {
      return await this.controlPlane.$transaction(async (tx) => {
        // Bloquea la fila del token sin usar: una rotación o recuperación
        // simultánea de la misma familia queda en fila y luego no la encuentra.
        const unused = await tx.refreshToken.updateMany({
          where: { id: unusedId, revokedAt: null, replacedById: null },
          data: { revokedAt: now },
        });
        if (unused.count !== 1) return false;
        await tx.refreshToken.create({ data: next });
        const presented = await tx.refreshToken.updateMany({
          where: { id: presentedId, replacedById: unusedId },
          data: { replacedById: next.id, revokedAt: now },
        });
        if (presented.count !== 1) throw new ReissueAborted();
        return true;
      });
    } catch (error) {
      if (error instanceof ReissueAborted) return false;
      throw error;
    }
  }

  async revokeFamily(familyId: string, now: Date): Promise<void> {
    await this.controlPlane.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: now },
    });
  }

  async revokeAllForUser(userId: string, now: Date): Promise<void> {
    await this.controlPlane.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: now },
    });
  }

  findActivation(tokenHash: string): Promise<ActivationRecord | null> {
    return this.controlPlane.userActivation.findUnique({
      where: { tokenHash },
      select: { id: true, userId: true, expiresAt: true, usedAt: true },
    });
  }

  completeActivation(
    activationId: string,
    userId: string,
    passwordHash: string,
    now: Date,
  ): Promise<boolean> {
    return this.controlPlane.$transaction(async (tx) => {
      const claimed = await tx.userActivation.updateMany({
        where: { id: activationId, usedAt: null },
        data: { usedAt: now },
      });
      if (claimed.count !== 1) return false;
      // Los demás enlaces pendientes de la persona dejan de servir.
      await tx.userActivation.updateMany({
        where: { userId, usedAt: null },
        data: { usedAt: now },
      });
      await tx.platformUser.update({
        where: { id: userId },
        data: { passwordHash, emailVerified: true },
      });
      // Contraseña nueva: las sesiones abiertas se cierran.
      await tx.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now },
      });
      return true;
    });
  }
}

export function normalizeEmail(email: string): string {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

/** Deshace la transacción de `reissueRefreshToken` (otra petición se adelantó). */
class ReissueAborted extends Error {}
