/**
 * Arma el alta de tenants con sus piezas reales a partir del entorno: plano de
 * control, llaves de cifrado, API de Neon y CLI de Prisma.
 *
 * Variables: `CONTROL_PLANE_DATABASE_URL`, `TENANT_SECRETS_KEYS`,
 * `TENANT_SECRETS_ACTIVE_KEY`, `NEON_API_KEY`, `NEON_REGION_ID` y, opcionales,
 * `NEON_PROJECTS_LIMIT` (100), `NEON_MIN_CU` y `NEON_MAX_CU` (0.25).
 */
import { join } from 'node:path';
import { connectionCipherFromEnv } from '../connection-cipher';
import { createControlPlanePrisma } from '../control-plane-prisma';
import { ControlPlaneTenantResolver } from '../control-plane-tenant.resolver';
import { PrismaMigrationRunner } from '../migrations/prisma-migration-runner';
import {
  PRISMA_CLI,
  readMigrationNames,
  TENANT_MIGRATIONS_DIR,
  TENANT_PRISMA_CONFIG,
} from '../migrations/run-from-env';
import { PrismaTenantDirectory } from '../tenant-directory';
import { NeonClient } from './neon-client';
import { PrismaProvisioningStore } from './prisma-provisioning-store';
import type { NewTenant } from './provisioning-ports';
import {
  type ProvisioningConfig,
  ProvisioningError,
  type ProvisioningReport,
  TenantProvisioningJob,
} from './tenant-provisioning-job';

export interface ProvisionTenantOptions {
  /** Raíz del repositorio o del paquete desplegado. */
  readonly root: string;
  readonly log?: (line: string) => void;
}

type Env = Readonly<Record<string, string | undefined>>;

export async function provisionTenantFromEnv(
  env: Env,
  tenant: NewTenant,
  options: ProvisionTenantOptions,
): Promise<ProvisioningReport> {
  const { root, log } = options;
  const config = provisioningConfigFromEnv(
    env,
    readMigrationNames(join(root, TENANT_MIGRATIONS_DIR)),
  );
  const neon = new NeonClient({ apiKey: env['NEON_API_KEY'] ?? '' });
  const cipher = connectionCipherFromEnv(env);
  const controlPlane = createControlPlanePrisma(env);
  try {
    const job = new TenantProvisioningJob(
      {
        store: new PrismaProvisioningStore(controlPlane),
        neon,
        cipher,
        resolver: new ControlPlaneTenantResolver(
          new PrismaTenantDirectory(controlPlane),
          cipher,
        ),
        runner: new PrismaMigrationRunner({
          prismaCli: join(root, PRISMA_CLI),
          prismaConfig: join(root, TENANT_PRISMA_CONFIG),
          cwd: root,
        }),
        log,
      },
      config,
    );
    return await job.provision(tenant);
  } finally {
    await controlPlane.$disconnect();
  }
}

export function provisioningConfigFromEnv(
  env: Env,
  migrations: readonly string[],
): ProvisioningConfig {
  const regionId = env['NEON_REGION_ID']?.trim();
  if (!regionId) {
    throw new ProvisioningError(
      'INVALID_INPUT',
      'Falta NEON_REGION_ID (la región de las bases; ver .env.example)',
    );
  }
  return {
    regionId,
    projectsLimit: numberFromEnv(env, 'NEON_PROJECTS_LIMIT', 100),
    minComputeUnits: numberFromEnv(env, 'NEON_MIN_CU', 0.25),
    maxComputeUnits: numberFromEnv(env, 'NEON_MAX_CU', 0.25),
    migrations,
  };
}

function numberFromEnv(env: Env, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new ProvisioningError('INVALID_INPUT', `${name} debe ser un número`);
  }
  return value;
}
