/**
 * Arma el job de migraciones con sus piezas reales a partir del entorno:
 * plano de control (`CONTROL_PLANE_DATABASE_URL`), llaves de cifrado
 * (`TENANT_SECRETS_KEYS`) y el CLI de Prisma. Solo esta librería sabe de
 * conexiones (regla 7): quien llama solo pasa opciones.
 */
import { readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { connectionCipherFromEnv } from '../connection-cipher';
import { createControlPlanePrisma } from '../control-plane-prisma';
import { ControlPlaneTenantResolver } from '../control-plane-tenant.resolver';
import { PrismaTenantDirectory } from '../tenant-directory';
import { PrismaMigrationRunner } from './prisma-migration-runner';
import { PrismaMigrationStore } from './prisma-migration-store';
import {
  type MigrationJobOptions,
  type MigrationJobReport,
  TenantMigrationJob,
} from './tenant-migration-job';

export interface RunTenantMigrationsOptions extends Omit<
  MigrationJobOptions,
  'migrations' | 'concurrency'
> {
  /** Raíz del repositorio o del paquete desplegado. */
  readonly root: string;
  /** Por defecto, la mitad de los núcleos (la prueba de Neon: ~4 por cada 8). */
  readonly concurrency?: number;
  readonly log?: (line: string) => void;
}

/** Ubicaciones relativas a `root`. */
export const TENANT_PRISMA_CONFIG =
  'libs/backend/tenancy/prisma/tenant/prisma.config.ts';
export const TENANT_MIGRATIONS_DIR =
  'libs/backend/tenancy/prisma/tenant/migrations';
export const PRISMA_CLI = 'node_modules/prisma/build/index.js';

/** Carpetas de migración en orden (el nombre empieza por la fecha). */
export function readMigrationNames(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

export function defaultConcurrency(): number {
  return Math.max(1, Math.floor(availableParallelism() / 2));
}

export async function runTenantMigrationsFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  options: RunTenantMigrationsOptions,
): Promise<MigrationJobReport> {
  const { root, log, concurrency, ...jobOptions } = options;
  const controlPlane = createControlPlanePrisma(env);
  try {
    const job = new TenantMigrationJob({
      store: new PrismaMigrationStore(controlPlane),
      runner: new PrismaMigrationRunner({
        prismaCli: join(root, PRISMA_CLI),
        prismaConfig: join(root, TENANT_PRISMA_CONFIG),
        cwd: root,
      }),
      resolver: new ControlPlaneTenantResolver(
        new PrismaTenantDirectory(controlPlane),
        connectionCipherFromEnv(env),
      ),
      log,
    });
    return await job.run({
      ...jobOptions,
      migrations: readMigrationNames(join(root, TENANT_MIGRATIONS_DIR)),
      concurrency: concurrency ?? defaultConcurrency(),
    });
  } finally {
    await controlPlane.$disconnect();
  }
}
