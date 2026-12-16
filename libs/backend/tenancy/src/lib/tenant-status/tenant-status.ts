/**
 * Suspender y reactivar un comercio (comando `set-tenant-status`,
 * docs/arquitectura.md §5).
 *
 * - Solo soporte interno (`isStaff`): suspender es una decisión de cobro, no
 *   del dueño.
 * - Solo `ACTIVE` ↔ `SUSPENDED`. Cancelar o dar de alta van por otros caminos.
 * - Cada cambio queda en `TenantStatusChange` con su motivo: es la evidencia
 *   ante un reclamo.
 *
 * Con el comercio suspendido, las cajas siguen vendiendo sin red y sus
 * eventos esperan en el outbox; el sync responde `TENANT_SUSPENDED`. Las
 * personas siguen entrando a app-admin, con aviso.
 */
import type {
  PrismaClient as ControlPlanePrismaClient,
  TenantStatus,
} from '../../generated/control-plane/client';
import { isUuid } from '../device-auth/device-registry';

export type SettableTenantStatus = Extract<
  TenantStatus,
  'ACTIVE' | 'SUSPENDED'
>;
export const SETTABLE_TENANT_STATUSES: readonly SettableTenantStatus[] = [
  'ACTIVE',
  'SUSPENDED',
];

export type TenantStatusErrorCode =
  | 'INVALID_INPUT'
  | 'TENANT_NOT_FOUND'
  | 'OPERATOR_NOT_ALLOWED'
  | 'TRANSITION_NOT_ALLOWED';

/** Error del comando `set-tenant-status` (para el operador). */
export class TenantStatusError extends Error {
  override readonly name = 'TenantStatusError';
  constructor(
    readonly code: TenantStatusErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface TenantStatusChangeRecord {
  readonly tenantId: string;
  readonly from: TenantStatus;
  readonly to: SettableTenantStatus;
  readonly reason: string;
  readonly changedBy: string;
  readonly now: Date;
}

/**
 * Plano de control para el cambio de estado. Puerto estrecho para probar
 * `setTenantStatus` sin base de datos.
 */
export abstract class TenantStatusStore {
  abstract findTenant(
    idOrSlug: string,
  ): Promise<{ id: string; slug: string; status: TenantStatus } | null>;
  /** Id del `PlatformUser` si es soporte interno. */
  abstract findStaff(email: string): Promise<string | null>;
  /**
   * Cambia el estado solo si sigue en `from`, y registra el cambio, todo o
   * nada. `false` si otro lo cambió entretanto.
   */
  abstract changeStatus(change: TenantStatusChangeRecord): Promise<boolean>;
}

export interface SetTenantStatusInput {
  /** Id o slug del tenant. */
  readonly tenant: string;
  readonly status: string;
  readonly operatorEmail: string;
  readonly reason: string;
}

/**
 * - `CHANGED`: pasó de `from` a `to`.
 * - `UNCHANGED`: ya estaba en ese estado; no se registra nada (idempotente).
 */
export interface TenantStatusReport {
  readonly outcome: 'CHANGED' | 'UNCHANGED';
  readonly tenantId: string;
  readonly slug: string;
  readonly from: TenantStatus;
  readonly to: SettableTenantStatus;
}

const MAX_REASON_LENGTH = 500;

export async function setTenantStatus(
  store: TenantStatusStore,
  input: SetTenantStatusInput,
  clock: () => Date = () => new Date(),
): Promise<TenantStatusReport> {
  const to = SETTABLE_TENANT_STATUSES.find((s) => s === input.status);
  if (!to) {
    throw new TenantStatusError(
      'INVALID_INPUT',
      `Estado inválido: use ${SETTABLE_TENANT_STATUSES.join(' o ')}`,
    );
  }
  const reason = input.reason.trim();
  if (!reason || reason.length > MAX_REASON_LENGTH) {
    throw new TenantStatusError(
      'INVALID_INPUT',
      `El motivo es obligatorio, de hasta ${MAX_REASON_LENGTH} caracteres`,
    );
  }
  const tenant = await store.findTenant(input.tenant);
  if (!tenant) {
    throw new TenantStatusError(
      'TENANT_NOT_FOUND',
      `No existe el tenant ${input.tenant}`,
    );
  }
  const operatorId = await store.findStaff(input.operatorEmail);
  if (!operatorId) {
    throw new TenantStatusError(
      'OPERATOR_NOT_ALLOWED',
      'Solo soporte interno puede suspender o reactivar un comercio',
    );
  }
  const report = {
    tenantId: tenant.id,
    slug: tenant.slug,
    from: tenant.status,
    to,
  };
  if (tenant.status === to) return { outcome: 'UNCHANGED', ...report };
  if (!SETTABLE_TENANT_STATUSES.some((s) => s === tenant.status)) {
    throw new TenantStatusError(
      'TRANSITION_NOT_ALLOWED',
      `El tenant ${tenant.slug} está en ${tenant.status}: solo se pasa entre ACTIVE y SUSPENDED`,
    );
  }
  const changed = await store.changeStatus({
    tenantId: tenant.id,
    from: tenant.status,
    to,
    reason,
    changedBy: operatorId,
    now: clock(),
  });
  if (!changed) {
    throw new TenantStatusError(
      'TRANSITION_NOT_ALLOWED',
      `El estado de ${tenant.slug} cambió mientras tanto; revíselo y repita`,
    );
  }
  return { outcome: 'CHANGED', ...report };
}

export class PrismaTenantStatusStore extends TenantStatusStore {
  constructor(private readonly controlPlane: ControlPlanePrismaClient) {
    super();
  }

  findTenant(idOrSlug: string) {
    return this.controlPlane.tenant.findUnique({
      where: isUuid(idOrSlug) ? { id: idOrSlug } : { slug: idOrSlug },
      select: { id: true, slug: true, status: true },
    });
  }

  async findStaff(email: string): Promise<string | null> {
    const user = await this.controlPlane.platformUser.findUnique({
      where: { email: email.trim().toLowerCase() },
      select: { id: true, isStaff: true },
    });
    return user?.isStaff ? user.id : null;
  }

  changeStatus(c: TenantStatusChangeRecord): Promise<boolean> {
    return this.controlPlane.$transaction(async (tx) => {
      const updated = await tx.tenant.updateMany({
        where: { id: c.tenantId, status: c.from },
        data: { status: c.to },
      });
      if (updated.count !== 1) return false;
      await tx.tenantStatusChange.create({
        data: {
          tenantId: c.tenantId,
          fromStatus: c.from,
          toStatus: c.to,
          reason: c.reason,
          changedBy: c.changedBy,
          changedAt: c.now,
        },
      });
      return true;
    });
  }
}
