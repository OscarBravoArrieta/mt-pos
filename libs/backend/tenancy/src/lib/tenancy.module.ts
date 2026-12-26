import {
  Global,
  Inject,
  Injectable,
  Module,
  type OnModuleDestroy,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ClsModule } from 'nestjs-cls';
import { clientCacheOptionsFromEnv } from './client-cache';
import { connectionCipherFromEnv } from './connection-cipher';
import {
  type ControlPlanePrismaClient,
  createControlPlanePrisma,
} from './control-plane-prisma';
import { ControlPlaneTenantResolver } from './control-plane-tenant.resolver';
import { DeviceAuthGuard } from './device-auth/device-auth.guard';
import { DeviceAuthService } from './device-auth/device-auth.service';
import { PrismaDeviceRegistry } from './device-auth/device-registry';
import { deviceTokenSignerFromEnv } from './device-auth/device-token';
import { TenantConnectionResolver } from './tenant-connection';
import { PrismaTenantDirectory } from './tenant-directory';
import {
  TENANT_CLIENT_CACHE_OPTIONS,
  TenantPrismaService,
} from './tenant-prisma.service';

const CONTROL_PLANE_PRISMA = Symbol('CONTROL_PLANE_PRISMA');

/** Cierra el cliente del plano de control al apagar el backend. */
@Injectable()
class ControlPlaneShutdown implements OnModuleDestroy {
  constructor(
    @Inject(CONTROL_PLANE_PRISMA)
    private readonly controlPlane: ControlPlanePrismaClient,
  ) {}

  onModuleDestroy(): Promise<void> {
    return this.controlPlane.$disconnect();
  }
}

/**
 * Tenancy del backend (docs/arquitectura.md §5, «Resolución del tenant por
 * petición»):
 *
 * 1. `DeviceAuthGuard` (global) valida el JWT de la caja y pone el tenant y
 *    el dispositivo en el contexto de nestjs-cls (regla 8). Lo marcado con
 *    `@Public()` no exige token.
 * 2. `TenantPrismaService` entrega el cliente de la base de ese tenant; la
 *    cadena sale del plano de control (`ControlPlaneTenantResolver`).
 *
 * Variables: CONTROL_PLANE_DATABASE_URL, TENANT_SECRETS_KEYS,
 * TENANT_SECRETS_ACTIVE_KEY, DEVICE_TOKEN_KEYS y DEVICE_TOKEN_ACTIVE_KEY.
 */
@Global()
@Module({
  imports: [
    // Solo abre el contexto de cada petición; el tenant lo pone el guard.
    ClsModule.forRoot({ global: true, middleware: { mount: true } }),
  ],
  providers: [
    TenantPrismaService,
    {
      // Tope del caché de clientes por réplica (docs/pruebas-de-concepto/neon.md §7).
      provide: TENANT_CLIENT_CACHE_OPTIONS,
      useFactory: () => clientCacheOptionsFromEnv(process.env),
    },
    {
      provide: CONTROL_PLANE_PRISMA,
      useFactory: () => createControlPlanePrisma(process.env),
    },
    ControlPlaneShutdown,
    {
      provide: TenantConnectionResolver,
      inject: [CONTROL_PLANE_PRISMA],
      useFactory: (controlPlane: ControlPlanePrismaClient) =>
        new ControlPlaneTenantResolver(
          new PrismaTenantDirectory(controlPlane),
          connectionCipherFromEnv(process.env),
        ),
    },
    {
      provide: DeviceAuthService,
      inject: [CONTROL_PLANE_PRISMA],
      useFactory: (controlPlane: ControlPlanePrismaClient) =>
        new DeviceAuthService(
          new PrismaDeviceRegistry(controlPlane),
          deviceTokenSignerFromEnv(process.env),
        ),
    },
    { provide: APP_GUARD, useClass: DeviceAuthGuard },
  ],
  exports: [TenantPrismaService, DeviceAuthService],
})
export class TenancyModule {}
