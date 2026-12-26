/**
 * Desbloqueo por soporte de una caja marcada como base vieja (comando
 * `clear-stale-base`; docs/specs/protocolo-sync.md, «Base restaurada»).
 *
 * La caja marca `stale_since` si su `local_seq` va atrás de lo que el
 * servidor recibió o si el servidor le responde `LOCAL_SEQ_REUSED`, y deja de
 * vender: repetiría consecutivos DIAN (regla 6). La marca no se borra sola,
 * porque una copia de verdad que vendió más allá del hueco tampoco va atrás.
 * Ante un falso positivo hace falta una decisión humana:
 *
 * - Solo soporte interno (`isStaff`), con motivo obligatorio. Antes, soporte
 *   revisa los `SyncConflict` de la terminal y confirma que no hay otra caja
 *   activa con la misma terminal.
 * - Queda en `DeviceRegistration` (`staleClearedAt`, `staleClearedBy`,
 *   `staleClearReason`): quién, cuándo y por qué. Cada uso es una decisión
 *   nueva y mueve la hora. La hora es la de la base del plano de control
 *   (`now()`), no la del equipo de soporte: la caja la compara con horas del
 *   servidor, y un equipo adelantado la desbloquearía de más.
 * - Volver a emparejar la caja borra el desbloqueo (`redeemPairingCode`).
 * - La caja lo recibe en `syncPush`/`syncPull` (`staleClearedAt`) y borra su
 *   marca solo si es anterior al desbloqueo y ya no va atrás.
 *
 * Límite: desbloquear una copia de verdad mientras el original sigue
 * vendiendo hace que las dos repitan consecutivos.
 */
import type { PrismaClient as ControlPlanePrismaClient } from '../../generated/control-plane/client';
import { isUuid } from '../device-auth/device-registry';

export type ClearStaleBaseErrorCode =
  | 'INVALID_INPUT'
  | 'TENANT_NOT_FOUND'
  | 'OPERATOR_NOT_ALLOWED'
  | 'DEVICE_NOT_FOUND'
  | 'DEVICE_REVOKED';

/** Error del comando `clear-stale-base` (para el operador). */
export class ClearStaleBaseError extends Error {
  override readonly name = 'ClearStaleBaseError';
  constructor(
    readonly code: ClearStaleBaseErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface StaleBaseClearance {
  readonly tenantId: string;
  readonly deviceId: string;
  readonly clearedBy: string;
  readonly reason: string;
}

export type ClearOutcome =
  | { readonly outcome: 'CLEARED'; readonly clearedAt: Date }
  | { readonly outcome: 'NOT_FOUND' }
  | { readonly outcome: 'REVOKED' };

/** Plano de control para el desbloqueo. Puerto estrecho para probar sin base. */
export abstract class StaleBaseClearanceStore {
  abstract findTenant(
    idOrSlug: string,
  ): Promise<{ id: string; slug: string } | null>;
  /** Id del `PlatformUser` si es soporte interno. */
  abstract findStaff(email: string): Promise<string | null>;
  /**
   * Registra el desbloqueo en la caja de ese tenant, con la hora de la base,
   * solo si no está revocada: una caja revocada no sincroniza y debe
   * emparejarse de nuevo.
   */
  abstract clear(clearance: StaleBaseClearance): Promise<ClearOutcome>;
}

export interface ClearStaleBaseInput {
  /** Id o slug del tenant. */
  readonly tenant: string;
  /** `Terminal.id` de la caja (su `deviceId`). */
  readonly terminalId: string;
  readonly operatorEmail: string;
  readonly reason: string;
}

export interface ClearStaleBaseReport {
  readonly tenantId: string;
  readonly slug: string;
  readonly terminalId: string;
  readonly clearedAt: Date;
}

const MAX_REASON_LENGTH = 500;

export async function clearStaleBase(
  store: StaleBaseClearanceStore,
  input: ClearStaleBaseInput,
): Promise<ClearStaleBaseReport> {
  if (!isUuid(input.terminalId)) {
    throw new ClearStaleBaseError(
      'INVALID_INPUT',
      'La terminal debe ser el id (UUID) de la caja',
    );
  }
  const reason = input.reason.trim();
  if (!reason || reason.length > MAX_REASON_LENGTH) {
    throw new ClearStaleBaseError(
      'INVALID_INPUT',
      `El motivo es obligatorio, de hasta ${MAX_REASON_LENGTH} caracteres`,
    );
  }
  const tenant = await store.findTenant(input.tenant);
  if (!tenant) {
    throw new ClearStaleBaseError(
      'TENANT_NOT_FOUND',
      `No existe el tenant ${input.tenant}`,
    );
  }
  const operatorId = await store.findStaff(input.operatorEmail);
  if (!operatorId) {
    throw new ClearStaleBaseError(
      'OPERATOR_NOT_ALLOWED',
      'Solo soporte interno puede desbloquear una caja con base vieja',
    );
  }
  const result = await store.clear({
    tenantId: tenant.id,
    deviceId: input.terminalId,
    clearedBy: operatorId,
    reason,
  });
  if (result.outcome === 'NOT_FOUND') {
    throw new ClearStaleBaseError(
      'DEVICE_NOT_FOUND',
      `El tenant ${tenant.slug} no tiene la caja ${input.terminalId}`,
    );
  }
  if (result.outcome === 'REVOKED') {
    throw new ClearStaleBaseError(
      'DEVICE_REVOKED',
      `La caja ${input.terminalId} está revocada: no sincroniza`,
    );
  }
  return {
    tenantId: tenant.id,
    slug: tenant.slug,
    terminalId: input.terminalId,
    clearedAt: result.clearedAt,
  };
}

export class PrismaStaleBaseClearanceStore extends StaleBaseClearanceStore {
  constructor(private readonly controlPlane: ControlPlanePrismaClient) {
    super();
  }

  findTenant(idOrSlug: string) {
    return this.controlPlane.tenant.findUnique({
      where: isUuid(idOrSlug) ? { id: idOrSlug } : { slug: idOrSlug },
      select: { id: true, slug: true },
    });
  }

  async findStaff(email: string): Promise<string | null> {
    const user = await this.controlPlane.platformUser.findUnique({
      where: { email: email.trim().toLowerCase() },
      select: { id: true, isStaff: true },
    });
    return user?.isStaff ? user.id : null;
  }

  async clear(c: StaleBaseClearance): Promise<ClearOutcome> {
    // La hora de la base (UTC, como guarda Prisma un TIMESTAMP(3)), no la del
    // equipo que corre el comando.
    const rows = await this.controlPlane.$queryRaw<{ clearedAt: Date }[]>`
      UPDATE "DeviceRegistration"
         SET "staleClearedAt" = (now() AT TIME ZONE 'UTC')::timestamp(3),
             "staleClearedBy" = ${c.clearedBy}::uuid,
             "staleClearReason" = ${c.reason}
       WHERE "id" = ${c.deviceId}::uuid
         AND "tenantId" = ${c.tenantId}::uuid
         AND "revokedAt" IS NULL
      RETURNING "staleClearedAt" AS "clearedAt"`;
    const [row] = rows;
    if (row) return { outcome: 'CLEARED', clearedAt: row.clearedAt };
    const device = await this.controlPlane.deviceRegistration.findFirst({
      where: { id: c.deviceId, tenantId: c.tenantId },
      select: { revokedAt: true },
    });
    return { outcome: device ? 'REVOKED' : 'NOT_FOUND' };
  }
}
