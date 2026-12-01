// Tenancy del backend: la única librería que sabe cómo se llega a la base de
// cada cliente (CLAUDE.md, reglas 7 y 8).
export { TenancyModule } from './lib/tenancy.module';
export {
  TenantPrismaService,
  type TenantPrismaClient,
} from './lib/tenant-prisma.service';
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
