/**
 * Dispositivos y códigos de emparejamiento en el plano de control. Es un
 * puerto estrecho para probar `DeviceAuthService` sin base de datos; la
 * implementación real usa el cliente Prisma del plano de control.
 */
import {
  Prisma,
  type PrismaClient as ControlPlanePrismaClient,
  type TenantStatus,
} from '../../generated/control-plane/client';

export interface TenantRecord {
  readonly id: string;
  readonly slug: string;
  readonly status: TenantStatus;
}

export interface DeviceRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly credentialHash: string;
  readonly revokedAt: Date | null;
  readonly tenantStatus: TenantStatus;
  /** Último desbloqueo de base vieja por soporte (`clear-stale-base`). */
  readonly staleClearedAt?: Date | null;
}

export interface NewPairingCode {
  readonly tenantId: string;
  readonly terminalId: string;
  readonly terminalName: string;
  readonly codeHash: string;
  readonly replace: boolean;
  readonly createdBy: string;
  readonly expiresAt: Date;
}

export interface PairingRedemption {
  readonly codeHash: string;
  readonly credentialHash: string;
  readonly platform: string;
  readonly appVersion: string;
  /** Terminal que la caja ya tiene configurada, si la tiene. */
  readonly expectedTerminalId?: string;
  readonly now: Date;
}

/**
 * - `PAIRED`: registro creado o, con `replace`, credencial reemplazada.
 * - `INVALID_CODE`: no existe, venció o ya se usó.
 * - `TENANT_NOT_ACTIVE`: el tenant dejó de estar ACTIVE desde que se emitió.
 * - `ALREADY_PAIRED`: la terminal ya tiene una caja activa y el código no
 *   pedía reemplazarla (la emparejaron con otro código entretanto).
 * - `TERMINAL_MISMATCH`: el código es de otra terminal que la que la caja ya
 *   tiene configurada.
 * - `REPLACE_WITHOUT_LOCAL_DATA`: la terminal ya tuvo una caja (código de
 *   `--replace`, o caja revocada) y quien canjea no presenta terminal, es
 *   decir, no tiene su base local. Con el mismo id reiniciaría `local_seq` y
 *   los consecutivos (reglas 3 y 6): se enrola como terminal nueva.
 *
 * Salvo `PAIRED`, nada cambia: el código sigue sin usar hasta que venza.
 */
export type RedemptionResult =
  | {
      readonly outcome: 'PAIRED';
      readonly deviceId: string;
      readonly tenantId: string;
    }
  | {
      readonly outcome:
        | 'INVALID_CODE'
        | 'TENANT_NOT_ACTIVE'
        | 'ALREADY_PAIRED'
        | 'TERMINAL_MISMATCH'
        | 'REPLACE_WITHOUT_LOCAL_DATA';
    };

export interface DeviceRevocation {
  readonly deviceId: string;
  readonly revokedBy: string;
  readonly reason: string | null;
  readonly now: Date;
}

/**
 * - `REVOKED`: la caja quedó revocada y sus códigos sin canjear, vencidos.
 * - `ALREADY_REVOKED`: ya lo estaba; nada cambia (idempotente).
 */
export type RevocationResult = 'REVOKED' | 'ALREADY_REVOKED';

/** Código sin usar ni vencer: para qué tenant y terminal fue emitido. */
export interface PendingPairingCode {
  readonly tenantId: string;
  readonly terminalId: string;
}

export abstract class DeviceRegistry {
  /** Por id (UUID) o por slug. */
  abstract findTenant(idOrSlug: string): Promise<TenantRecord | null>;
  /**
   * Id del `PlatformUser` si puede emparejar cajas del tenant: soporte
   * interno (`isStaff`) o dueño activo del comercio.
   */
  abstract findOperator(
    email: string,
    tenantId: string,
  ): Promise<string | null>;
  abstract findDevice(deviceId: string): Promise<DeviceRecord | null>;
  /**
   * Guarda el código y vence los que la terminal no ha canjeado, todo o
   * nada: solo sirve el último emitido. Así un código anterior (mal digitado,
   * repetido) no reemplaza la credencial de una caja recién emparejada.
   */
  abstract createPairingCode(code: NewPairingCode, now: Date): Promise<void>;
  /** Lee un código sin gastarlo; `null` si no existe, venció o ya se usó. */
  abstract findPairingCode(
    codeHash: string,
    now: Date,
  ): Promise<PendingPairingCode | null>;
  /** Canjea el código y registra el dispositivo, todo o nada. */
  abstract redeemPairingCode(
    redemption: PairingRedemption,
  ): Promise<RedemptionResult>;
  /**
   * Revoca la caja y vence los códigos de emparejamiento que su terminal no
   * ha canjeado, todo o nada: un código emitido antes no la rehabilita.
   */
  abstract revokeDevice(
    revocation: DeviceRevocation,
  ): Promise<RevocationResult>;
  /** Bitácora técnica: última vez que pidió token y su versión. */
  abstract recordSeen(
    deviceId: string,
    now: Date,
    appVersion: string,
  ): Promise<void>;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

/** Rollback de la transacción de canje con un resultado distinto de PAIRED. */
class RedemptionAborted extends Error {
  constructor(readonly result: RedemptionResult) {
    super(result.outcome);
  }
}

export class PrismaDeviceRegistry extends DeviceRegistry {
  constructor(private readonly controlPlane: ControlPlanePrismaClient) {
    super();
  }

  findTenant(idOrSlug: string): Promise<TenantRecord | null> {
    return this.controlPlane.tenant.findUnique({
      where: isUuid(idOrSlug) ? { id: idOrSlug } : { slug: idOrSlug },
      select: { id: true, slug: true, status: true },
    });
  }

  async findOperator(email: string, tenantId: string): Promise<string | null> {
    const user = await this.controlPlane.platformUser.findUnique({
      where: { email: email.trim().toLowerCase() },
      select: {
        id: true,
        isStaff: true,
        memberships: {
          where: { tenantId, active: true, isOwner: true },
          select: { id: true },
        },
      },
    });
    if (!user) return null;
    return user.isStaff || user.memberships.length > 0 ? user.id : null;
  }

  async findDevice(deviceId: string): Promise<DeviceRecord | null> {
    if (!isUuid(deviceId)) return null;
    const row = await this.controlPlane.deviceRegistration.findUnique({
      where: { id: deviceId },
      select: {
        id: true,
        tenantId: true,
        credentialHash: true,
        revokedAt: true,
        staleClearedAt: true,
        tenant: { select: { status: true } },
      },
    });
    return row
      ? {
          id: row.id,
          tenantId: row.tenantId,
          credentialHash: row.credentialHash,
          revokedAt: row.revokedAt,
          tenantStatus: row.tenant.status,
          staleClearedAt: row.staleClearedAt,
        }
      : null;
  }

  async createPairingCode(code: NewPairingCode, now: Date): Promise<void> {
    await this.controlPlane.$transaction(async (tx) => {
      // Dos emisiones simultáneas para la misma terminal van en fila: si no,
      // cada una vencería los códigos sin ver el de la otra y quedarían dos
      // vivos. El bloqueo es por terminal y se suelta al confirmar.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pairing:${code.terminalId}`}))`;
      await tx.devicePairingCode.updateMany({
        where: {
          terminalId: code.terminalId,
          usedAt: null,
          expiresAt: { gt: now },
        },
        data: { expiresAt: now },
      });
      await tx.devicePairingCode.create({ data: code });
    });
  }

  findPairingCode(
    codeHash: string,
    now: Date,
  ): Promise<PendingPairingCode | null> {
    return this.controlPlane.devicePairingCode.findFirst({
      where: { codeHash, usedAt: null, expiresAt: { gt: now } },
      select: { tenantId: true, terminalId: true },
    });
  }

  async redeemPairingCode(r: PairingRedemption): Promise<RedemptionResult> {
    try {
      return await this.controlPlane.$transaction(async (tx) => {
        // Reclamo atómico: dos canjes simultáneos del mismo código, uno gana.
        const claimed = await tx.devicePairingCode.updateMany({
          where: {
            codeHash: r.codeHash,
            usedAt: null,
            expiresAt: { gt: r.now },
          },
          data: { usedAt: r.now },
        });
        if (claimed.count !== 1) {
          throw new RedemptionAborted({ outcome: 'INVALID_CODE' });
        }
        const code = await tx.devicePairingCode.findUniqueOrThrow({
          where: { codeHash: r.codeHash },
          include: { tenant: { select: { status: true } } },
        });
        if (code.tenant.status !== 'ACTIVE') {
          throw new RedemptionAborted({ outcome: 'TENANT_NOT_ACTIVE' });
        }
        if (
          r.expectedTerminalId !== undefined &&
          r.expectedTerminalId !== code.terminalId
        ) {
          throw new RedemptionAborted({ outcome: 'TERMINAL_MISMATCH' });
        }
        if (code.replace && r.expectedTerminalId === undefined) {
          // Reinstalación sin base local: reiniciaría local_seq y los
          // consecutivos. Esa caja se enrola como terminal nueva (§2).
          throw new RedemptionAborted({
            outcome: 'REPLACE_WITHOUT_LOCAL_DATA',
          });
        }
        const existing = await tx.deviceRegistration.findUnique({
          where: { id: code.terminalId },
          select: { tenantId: true, revokedAt: true, credentialHash: true },
        });
        if (existing) {
          const active = existing.revokedAt === null;
          if (
            existing.tenantId !== code.tenantId ||
            (active && !code.replace)
          ) {
            throw new RedemptionAborted({ outcome: 'ALREADY_PAIRED' });
          }
          if (r.expectedTerminalId === undefined) {
            // Caja revocada que vuelve sin su base local: misma regla que
            // `--replace`.
            throw new RedemptionAborted({
              outcome: 'REPLACE_WITHOUT_LOCAL_DATA',
            });
          }
        }
        const registration = {
          name: code.terminalName,
          platform: r.platform,
          credentialHash: r.credentialHash,
          appVersion: r.appVersion,
          registeredBy: code.createdBy,
          registeredAt: r.now,
          lastSeenAt: null,
          revokedAt: null,
          revokedBy: null,
          revokeReason: null,
          // Cada emparejamiento es una caja nueva para soporte: un desbloqueo
          // de base vieja anterior no se hereda (clear-stale-base).
          staleClearedAt: null,
          staleClearedBy: null,
          staleClearReason: null,
        };
        // Sin registro, `create`: si otro canje de la misma terminal (con otro
        // código) se confirma antes, la llave única lo rechaza en vez de pisar
        // su credencial.
        if (existing) {
          // Solo si sigue como se leyó: otro canje de la misma terminal (con
          // otro código) que se confirmó antes no se pisa en silencio.
          const updated = await tx.deviceRegistration.updateMany({
            where: {
              id: code.terminalId,
              credentialHash: existing.credentialHash,
              revokedAt: existing.revokedAt,
            },
            data: registration,
          });
          if (updated.count !== 1) {
            throw new RedemptionAborted({ outcome: 'ALREADY_PAIRED' });
          }
        } else {
          await tx.deviceRegistration.create({
            data: {
              id: code.terminalId,
              tenantId: code.tenantId,
              ...registration,
            },
          });
        }
        return {
          outcome: 'PAIRED' as const,
          deviceId: code.terminalId,
          tenantId: code.tenantId,
        };
      });
    } catch (error) {
      // El rollback deja el código sin usar; el resultado viaja en el error.
      if (error instanceof RedemptionAborted) return error.result;
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        // Otro canje de la terminal ganó (ver arriba).
        return { outcome: 'ALREADY_PAIRED' };
      }
      throw error;
    }
  }

  async revokeDevice(v: DeviceRevocation): Promise<RevocationResult> {
    return this.controlPlane.$transaction(async (tx) => {
      const revoked = await tx.deviceRegistration.updateMany({
        where: { id: v.deviceId, revokedAt: null },
        data: {
          revokedAt: v.now,
          revokedBy: v.revokedBy,
          revokeReason: v.reason,
        },
      });
      // También si ya estaba revocada: revocar de nuevo anula un código
      // emitido para rehabilitarla.
      await tx.devicePairingCode.updateMany({
        where: {
          terminalId: v.deviceId,
          usedAt: null,
          expiresAt: { gt: v.now },
        },
        data: { expiresAt: v.now },
      });
      return revoked.count === 1 ? 'REVOKED' : 'ALREADY_REVOKED';
    });
  }

  async recordSeen(
    deviceId: string,
    now: Date,
    appVersion: string,
  ): Promise<void> {
    await this.controlPlane.deviceRegistration.update({
      where: { id: deviceId },
      data: { lastSeenAt: now, appVersion },
    });
  }
}
