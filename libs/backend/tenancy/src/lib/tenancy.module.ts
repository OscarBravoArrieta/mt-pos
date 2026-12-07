import { Global, Module } from '@nestjs/common';
import { ClsModule } from 'nestjs-cls';
import {
  EnvSingleTenantResolver,
  POC_TENANT_ID,
} from './env-single-tenant.resolver';
import { clientCacheOptionsFromEnv } from './client-cache';
import { TENANT_ID_KEY, TenantConnectionResolver } from './tenant-connection';
import {
  TENANT_CLIENT_CACHE_OPTIONS,
  TenantPrismaService,
} from './tenant-prisma.service';

/**
 * Tenancy del backend. Pone el tenant de cada petición en el contexto
 * (nestjs-cls, regla 8) y expone `TenantPrismaService`.
 *
 * Prueba de concepto offline: un solo tenant, `poc`. La identificación real
 * del tenant (por el JWT de la caja, docs/arquitectura.md §5) llega con la
 * prueba de Neon y el plano de control.
 */
@Global()
@Module({
  imports: [
    ClsModule.forRoot({
      global: true,
      middleware: {
        mount: true,
        setup: (cls) => cls.set(TENANT_ID_KEY, POC_TENANT_ID),
      },
    }),
  ],
  providers: [
    TenantPrismaService,
    {
      // Tope del caché de clientes por réplica (docs/pruebas-de-concepto/neon.md §7).
      provide: TENANT_CLIENT_CACHE_OPTIONS,
      useFactory: () => clientCacheOptionsFromEnv(process.env),
    },
    {
      provide: TenantConnectionResolver,
      useFactory: () => new EnvSingleTenantResolver(process.env),
    },
  ],
  exports: [TenantPrismaService],
})
export class TenancyModule {}
