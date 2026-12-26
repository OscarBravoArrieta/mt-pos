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
    const resolver = new ControlPlaneTenantResolver(
      new PrismaTenantDirectory(controlPlane),
      connectionCipherFromEnv(env),
    );
    const db = new TenantPrismaClient({
      adapter: new PrismaPg({
        connectionString: await resolver.resolveDatabaseUrl(found.id),
      }),
    });
    try {
      return await work(db, found.slug);
    } finally {
      await db.$disconnect();
    }
  } finally {
    await controlPlane.$disconnect();
  }
}
