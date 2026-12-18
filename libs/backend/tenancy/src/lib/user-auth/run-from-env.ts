/**
 * `invite-user` con las piezas reales: plano de control, llaves de las cadenas
 * y la base del tenant.
 *
 * Variables: `CONTROL_PLANE_DATABASE_URL`, `TENANT_SECRETS_KEYS`,
 * `TENANT_SECRETS_ACTIVE_KEY` y `ADMIN_BASE_URL` (para el enlace).
 */
import { PrismaPg } from '@prisma/adapter-pg';
import type { PrismaClient as ControlPlanePrismaClient } from '../../generated/control-plane/client';
import {
  Prisma,
  PrismaClient as TenantPrismaClient,
} from '../../generated/tenant/client';
import { connectionCipherFromEnv } from '../connection-cipher';
import { createControlPlanePrisma } from '../control-plane-prisma';
import { ControlPlaneTenantResolver } from '../control-plane-tenant.resolver';
import { PrismaDeviceRegistry } from '../device-auth/device-registry';
import { PrismaTenantDirectory } from '../tenant-directory';
import {
  activationLink,
  type InviteControlPlane,
  InviteError,
  type InviteTenantDb,
  inviteUser,
  type InviteUserInput,
  type InviteUserResult,
} from './invite-user';
import { isPasswordHash } from './password';

type Env = Readonly<Record<string, string | undefined>>;

/** Contraseña inutilizable de un invitado que aún no activa su cuenta. */
const NO_PASSWORD = '!';

export interface InviteUserReport extends InviteUserResult {
  /** Enlace para la persona; `null` si ya tenía contraseña. */
  readonly activationLink: string | null;
}

export async function inviteUserFromEnv(
  env: Env,
  input: InviteUserInput,
): Promise<InviteUserReport> {
  const baseUrl = env['ADMIN_BASE_URL']?.trim();
  if (!baseUrl || !/^https?:\/\//.test(baseUrl)) {
    throw new InviteError(
      'INVALID_INPUT',
      'Falta ADMIN_BASE_URL (p. ej. http://localhost:4200; ver .env.example)',
    );
  }
  const controlPlane = createControlPlanePrisma(env);
  const resolver = new ControlPlaneTenantResolver(
    new PrismaTenantDirectory(controlPlane),
    connectionCipherFromEnv(env),
  );
  const opened: TenantPrismaClient[] = [];
  try {
    const result = await inviteUser(
      {
        controlPlane: prismaInviteControlPlane(controlPlane),
        tenantDb: async (tenantId) => {
          const tenant = new TenantPrismaClient({
            adapter: new PrismaPg({
              connectionString: await resolver.resolveDatabaseUrl(tenantId),
            }),
          });
          opened.push(tenant);
          return prismaInviteTenantDb(tenant);
        },
      },
      input,
    );
    return {
      ...result,
      activationLink: result.activationToken
        ? activationLink(baseUrl, result.activationToken)
        : null,
    };
  } finally {
    await Promise.all(opened.map((client) => client.$disconnect()));
    await controlPlane.$disconnect();
  }
}

function prismaInviteControlPlane(
  db: ControlPlanePrismaClient,
): InviteControlPlane {
  const devices = new PrismaDeviceRegistry(db);
  return {
    findTenant: (idOrSlug) => devices.findTenant(idOrSlug),
    findOperator: (email, tenantId) => devices.findOperator(email, tenantId),
    async findPlatformUser(email) {
      const row = await db.platformUser.findUnique({
        where: { email },
        select: { id: true, passwordHash: true },
      });
      return row
        ? { id: row.id, hasPassword: isPasswordHash(row.passwordHash) }
        : null;
    },
    async createPlatformUser({ id, email, name }) {
      await db.platformUser.create({
        data: { id, email, name, passwordHash: NO_PASSWORD },
      });
    },
    async findMembership(userId, tenantId) {
      const row = await db.tenantMembership.findUnique({
        where: { userId_tenantId: { userId, tenantId } },
        select: { tenantUserId: true },
      });
      return row?.tenantUserId ?? null;
    },
    async upsertMembership({ userId, tenantId, tenantUserId, isOwner }) {
      await db.tenantMembership.upsert({
        where: { userId_tenantId: { userId, tenantId } },
        create: { userId, tenantId, tenantUserId, isOwner },
        // Reactiva; `--owner` promueve, pero invitar sin él no degrada.
        update: { active: true, ...(isOwner ? { isOwner: true } : {}) },
      });
    },
    async createActivation(data) {
      await db.userActivation.create({ data });
    },
  };
}

function prismaInviteTenantDb(db: TenantPrismaClient): InviteTenantDb {
  return {
    async findUserByEmail(email) {
      const row = await db.user.findFirst({
        where: { email: { equals: email, mode: 'insensitive' } },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      });
      return row?.id ?? null;
    },
    async upsertUser({ id, email, name }) {
      await db.user.upsert({
        where: { id },
        create: { id, email, name },
        // Reactiva un usuario dado de baja; el nombre lo mantiene el comercio.
        update: { email, active: true, deletedAt: null },
      });
    },
    async ensureSystemRole(name, rules) {
      const existing = await db.role.findUnique({
        where: { name },
        select: { isSystem: true },
      });
      if (existing && !existing.isSystem) return null;
      const role = await db.role.upsert({
        where: { name },
        create: {
          name,
          isSystem: true,
          rules: rules as Prisma.InputJsonValue,
        },
        // Las reglas las mantiene el comercio; solo se restaura si se borró.
        update: { deletedAt: null },
        select: { id: true },
      });
      return role.id;
    },
    async ensureUserRole(userId, roleId) {
      // `branchId` nulo: el UNIQUE no lo cubre (NULL distinto de NULL).
      const existing = await db.userRole.findFirst({
        where: { userId, roleId, branchId: null },
        select: { id: true },
      });
      if (!existing) {
        await db.userRole.create({ data: { userId, roleId, branchId: null } });
      }
    },
  };
}
