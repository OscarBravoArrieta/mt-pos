/**
 * Invitación de una persona a un comercio (comando `invite-user`,
 * docs/arquitectura.md §5). Es idempotente por correo:
 *
 * 1. En la base del tenant: el `User` (por correo, o el que ya enlaza la
 *    membresía), el rol de sistema pedido (`admin` por defecto; reglas de
 *    `@mt-pos/shared-authz`) y su `UserRole` en todas las sucursales. Los
 *    roles se suman: invitar de nuevo con otro rol no quita el anterior.
 * 2. En el plano de control: el `PlatformUser` (sin contraseña utilizable si
 *    es nuevo) y la `TenantMembership`.
 * 3. Si la persona aún no tiene contraseña, un enlace de activación de un
 *    solo uso, válido 24 horas. Solo se guarda su SHA-256; el token va en el
 *    fragmento (`#`) del enlace para que no quede en logs ni en `Referer`.
 *
 * Las dos bases no comparten transacción: si falla a mitad, repetir el mismo
 * comando completa lo que falta.
 */
import { randomBytes } from 'node:crypto';
import {
  isSystemRoleName,
  SYSTEM_ROLES,
  type SystemRoleName,
} from '@mt-pos/shared-authz';
import { newId } from '@mt-pos/shared-domain';
import type { TenantStatus } from '../../generated/control-plane/client';
import { hashSecret } from '../device-auth/device-secrets';
import { isUuid } from '../device-auth/device-registry';
import { normalizeEmail } from './user-registry';

export const ACTIVATION_TTL_MS = 24 * 60 * 60 * 1000;

export type InviteErrorCode =
  | 'INVALID_INPUT'
  | 'TENANT_NOT_FOUND'
  | 'TENANT_NOT_ACTIVE'
  | 'OPERATOR_NOT_ALLOWED'
  /** Ya hay un rol propio del comercio con el nombre del rol de sistema. */
  | 'ROLE_CONFLICT';

export class InviteError extends Error {
  override readonly name = 'InviteError';
  constructor(
    readonly code: InviteErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** Lo que el comando necesita del plano de control. */
export interface InviteControlPlane {
  findTenant(
    idOrSlug: string,
  ): Promise<{ id: string; slug: string; status: TenantStatus } | null>;
  /** Soporte (`isStaff`) o dueño activo del comercio. */
  findOperator(email: string, tenantId: string): Promise<string | null>;
  findPlatformUser(
    email: string,
  ): Promise<{ id: string; hasPassword: boolean } | null>;
  createPlatformUser(data: {
    id: string;
    email: string;
    name: string;
  }): Promise<void>;
  /** `tenantUserId` de la membresía, si ya existe. */
  findMembership(userId: string, tenantId: string): Promise<string | null>;
  upsertMembership(data: {
    userId: string;
    tenantId: string;
    tenantUserId: string;
    isOwner: boolean;
  }): Promise<void>;
  createActivation(data: {
    userId: string;
    tokenHash: string;
    createdBy: string;
    expiresAt: Date;
  }): Promise<void>;
}

/** Lo que el comando necesita de la base del tenant. */
export interface InviteTenantDb {
  findUserByEmail(email: string): Promise<string | null>;
  /** Crea el `User` si no existe con ese id (lo actualiza si existe). */
  upsertUser(data: { id: string; email: string; name: string }): Promise<void>;
  /**
   * Id del rol de sistema; lo crea si falta. `null` si ya existe un rol con
   * ese nombre que no es de sistema (creado por el comercio): no se usa,
   * porque sus reglas pueden dar más permisos que las del rol de sistema.
   */
  ensureSystemRole(name: string, rules: unknown): Promise<string | null>;
  /** `UserRole` sin sucursal (todas), si no existe. */
  ensureUserRole(userId: string, roleId: string): Promise<void>;
}

export interface InviteUserInput {
  readonly tenant: string;
  readonly email: string;
  readonly name: string;
  readonly operatorEmail: string;
  /** Dueño del comercio: exige el rol `admin`. */
  readonly owner: boolean;
  /** Rol de sistema; `admin` si no se indica. */
  readonly role?: SystemRoleName;
}

export interface InviteUserResult {
  readonly tenantSlug: string;
  readonly platformUserId: string;
  readonly tenantUserId: string;
  /** Token de activación; `null` si la persona ya tenía contraseña. */
  readonly activationToken: string | null;
  readonly activationExpiresAt: Date | null;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function inviteUser(
  deps: {
    readonly controlPlane: InviteControlPlane;
    readonly tenantDb: (tenantId: string) => Promise<InviteTenantDb>;
    readonly clock?: () => Date;
  },
  input: InviteUserInput,
): Promise<InviteUserResult> {
  const email = normalizeEmail(input.email);
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!EMAIL_PATTERN.test(email) || name.length === 0 || name.length > 120) {
    throw new InviteError(
      'INVALID_INPUT',
      'Correo inválido o nombre vacío (máximo 120 caracteres)',
    );
  }
  const role = input.role ?? 'admin';
  if (!isSystemRoleName(role)) {
    throw new InviteError(
      'INVALID_INPUT',
      `Rol desconocido; use uno de: ${Object.keys(SYSTEM_ROLES).join(', ')}`,
    );
  }
  if (input.owner && role !== 'admin') {
    throw new InviteError('INVALID_INPUT', 'El dueño del comercio es admin');
  }
  const { controlPlane } = deps;
  const tenant = await controlPlane.findTenant(input.tenant);
  if (!tenant) {
    throw new InviteError(
      'TENANT_NOT_FOUND',
      `No existe el tenant ${input.tenant}`,
    );
  }
  if (tenant.status !== 'ACTIVE') {
    throw new InviteError(
      'TENANT_NOT_ACTIVE',
      `El tenant ${tenant.slug} está en estado ${tenant.status}`,
    );
  }
  const operatorId = await controlPlane.findOperator(
    input.operatorEmail,
    tenant.id,
  );
  if (!operatorId) {
    throw new InviteError(
      'OPERATOR_NOT_ALLOWED',
      'El operador no existe o no es soporte ni dueño del comercio',
    );
  }

  // El rol, antes de escribir a la persona: si el nombre lo ocupa un rol
  // propio del comercio, no se invita.
  const tenantDb = await deps.tenantDb(tenant.id);
  const roleId = await tenantDb.ensureSystemRole(role, SYSTEM_ROLES[role]);
  if (roleId === null) {
    throw new InviteError(
      'ROLE_CONFLICT',
      `El comercio ya tiene un rol propio llamado «${role}»; cámbiele el nombre antes de invitar con ese rol de sistema`,
    );
  }

  // Identidad global: la misma persona puede estar en varios comercios.
  let platformUser = await controlPlane.findPlatformUser(email);
  if (!platformUser) {
    const id = newId();
    await controlPlane.createPlatformUser({ id, email, name });
    platformUser = { id, hasPassword: false };
  }

  // Usuario del comercio: la membresía manda; si no hay, se busca por correo.
  const tenantUserId =
    (await controlPlane.findMembership(platformUser.id, tenant.id)) ??
    (await tenantDb.findUserByEmail(email)) ??
    newId();
  if (!isUuid(tenantUserId)) {
    throw new InviteError('INVALID_INPUT', 'Id de usuario del tenant inválido');
  }
  await tenantDb.upsertUser({ id: tenantUserId, email, name });
  await tenantDb.ensureUserRole(tenantUserId, roleId);
  await controlPlane.upsertMembership({
    userId: platformUser.id,
    tenantId: tenant.id,
    tenantUserId,
    isOwner: input.owner,
  });

  if (platformUser.hasPassword) {
    return {
      tenantSlug: tenant.slug,
      platformUserId: platformUser.id,
      tenantUserId,
      activationToken: null,
      activationExpiresAt: null,
    };
  }
  const token = randomBytes(32).toString('base64url');
  const now = (deps.clock ?? (() => new Date()))();
  const expiresAt = new Date(now.getTime() + ACTIVATION_TTL_MS);
  await controlPlane.createActivation({
    userId: platformUser.id,
    tokenHash: hashSecret(token),
    createdBy: operatorId,
    expiresAt,
  });
  return {
    tenantSlug: tenant.slug,
    platformUserId: platformUser.id,
    tenantUserId,
    activationToken: token,
    activationExpiresAt: expiresAt,
  };
}

/** Enlace de activación: el token en el fragmento, que no viaja al servidor. */
export function activationLink(baseUrl: string, token: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/activar#${token}`;
}
