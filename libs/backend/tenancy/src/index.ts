// Tenancy del backend: la única librería que sabe cómo se llega a la base de
// cada cliente (CLAUDE.md, reglas 7 y 8).
export { TenancyModule } from './lib/tenancy.module';
export {
  TENANT_CLIENT_CACHE_OPTIONS,
  TenantPrismaService,
  type TenantPrismaClient,
} from './lib/tenant-prisma.service';
export {
  type ClientCacheOptions,
  clientCacheOptionsFromEnv,
  DEFAULT_CLIENT_CACHE_OPTIONS,
} from './lib/client-cache';
export {
  TenantResolutionError,
  type TenantResolutionErrorCode,
} from './lib/control-plane-tenant.resolver';
export {
  TENANT_ID_KEY,
  TenantConnectionResolver,
} from './lib/tenant-connection';
export {
  EnvSingleTenantResolver,
  POC_TENANT_ID,
} from './lib/env-single-tenant.resolver';
// Tipos del esquema del cliente (modelos, enums y el namespace Prisma) para
// los módulos de negocio. No exporta una instancia de PrismaClient.
export { Prisma } from './generated/tenant/client';
export type * from './generated/tenant/client';
export * from './generated/tenant/enums';
// Job de migraciones por oleadas. Quien lo llama solo pasa opciones; las
// conexiones las arma esta librería (regla 7).
export {
  runTenantMigrationsFromEnv,
  type RunTenantMigrationsOptions,
} from './lib/migrations/run-from-env';
export type { MigrationJobReport } from './lib/migrations/tenant-migration-job';
export { describeError } from './lib/migrations/apply-migrations';
// Alta de tenants: proyecto de Neon, cadenas cifradas y migración inicial.
export {
  provisionTenantFromEnv,
  type ProvisionTenantOptions,
} from './lib/provisioning/run-from-env';
export {
  ProvisioningError,
  type ProvisioningErrorCode,
  type ProvisioningReport,
} from './lib/provisioning/tenant-provisioning-job';
export type { NewTenant } from './lib/provisioning/provisioning-ports';
export { BusinessType } from './generated/control-plane/enums';
