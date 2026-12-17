/**
 * Abre la base de un comercio para un comando de soporte (p. ej.
 * `reconcile-stock`). Solo esta librería sabe resolver la conexión (regla 7):
 * el comando recibe el cliente y nunca ve la URL.
 *
 * Variables: CONTROL_PLANE_DATABASE_URL, TENANT_SECRETS_KEYS y
 * TENANT_SECRETS_ACTIVE_KEY (ver .env.example).
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient as TenantPrismaClient } from '../generated/tenant/client';
import { connectionCipherFromEnv } from './connection-cipher';
import { createControlPlanePrisma } from './control-plane-prisma';
import { ControlPlaneTenantResolver } from './control-plane-tenant.resolver';
import { PrismaDeviceRegistry } from './device-auth/device-registry';
import { PrismaTenantDirectory } from './tenant-directory';

type Env = Readonly<Record<string, string | undefined>>;

export type TenantDatabaseErrorCode = 'TENANT_NOT_FOUND' | 'TENANT_NOT_OPEN';

export class TenantDatabaseError extends Error {
  override readonly name = 'TenantDatabaseError';
  constructor(
    readonly code: TenantDatabaseErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Corre `work` con el cliente de la base del comercio (slug o id) y cierra las
 * conexiones al terminar. Solo comercios `ACTIVE` o `SUSPENDED`: uno en
 * aprovisionamiento o cancelado no tiene una base en uso.
 */
export async function withTenantDatabaseFromEnv<T>(
  env: Env,
  tenant: string,
  work: (db: TenantPrismaClient, tenantSlug: string) => Promise<T>,
): Promise<T> {
  const controlPlane = createControlPlanePrisma(env);
  try {
    const found = await new PrismaDeviceRegistry(controlPlane).findTenant(
      tenant.trim(),
    );
    if (!found) {
      throw new TenantDatabaseError('TENANT_NOT_FOUND', 'Comercio desconocido');
    }
    if (found.status !== 'ACTIVE' && found.status !== 'SUSPENDED') {
      throw new TenantDatabaseError(
        'TENANT_NOT_OPEN',
        `El comercio está ${found.status}`,
      );
    }
    return await openTenant(controlPlane, env, found, work);
  } finally {
    await controlPlane.$disconnect();
  }
}

/** Resultado de un comercio en `forEachTenantDatabaseFromEnv`. */
export type TenantWorkResult<T> =
  | { readonly tenantSlug: string; readonly ok: true; readonly value: T }
  | {
      readonly tenantSlug: string;
      readonly ok: false;
      readonly error: unknown;
    };

/**
 * Corre `work` en la base de cada comercio `ACTIVE` o `SUSPENDED` que ya
 * tiene base, uno tras otro y en orden de slug. El fallo de uno no detiene a
 * los demás: queda en su resultado.
 */
export async function forEachTenantDatabaseFromEnv<T>(
  env: Env,
  work: (db: TenantPrismaClient, tenantSlug: string) => Promise<T>,
): Promise<TenantWorkResult<T>[]> {
  const controlPlane = createControlPlanePrisma(env);
  try {
    const tenants = await controlPlane.tenant.findMany({
      where: {
        status: { in: ['ACTIVE', 'SUSPENDED'] },
        database: { isNot: null },
      },
      select: { id: true, slug: true },
      orderBy: { slug: 'asc' },
    });
    const results: TenantWorkResult<T>[] = [];
    for (const tenant of tenants) {
      try {
        const value = await openTenant(controlPlane, env, tenant, work);
        results.push({ tenantSlug: tenant.slug, ok: true, value });
      } catch (error) {
        results.push({ tenantSlug: tenant.slug, ok: false, error });
      }
    }
    return results;
  } finally {
    await controlPlane.$disconnect();
  }
}

async function openTenant<T>(
  controlPlane: ReturnType<typeof createControlPlanePrisma>,
  env: Env,
  tenant: { readonly id: string; readonly slug: string },
  work: (db: TenantPrismaClient, tenantSlug: string) => Promise<T>,
): Promise<T> {
  const resolver = new ControlPlaneTenantResolver(
    new PrismaTenantDirectory(controlPlane),
    connectionCipherFromEnv(env),
  );
  const db = new TenantPrismaClient({
    adapter: new PrismaPg({
      connectionString: await resolver.resolveDatabaseUrl(tenant.id),
    }),
  });
  try {
    return await work(db, tenant.slug);
  } finally {
    await db.$disconnect();
  }
}
