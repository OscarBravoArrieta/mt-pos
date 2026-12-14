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
import { AccessTokenSigner, accessTokenSignerFromEnv } from './access-token';
import { ACCESS_TOKEN_SIGNER, AccessTokenGuard } from './access-token.guard';
import { DeviceAuthService } from './device-auth/device-auth.service';
import { DeviceAccessGate } from './device-auth/device-access';
import { PrismaDeviceRegistry } from './device-auth/device-registry';
import {
  PrismaTerminalProgress,
  TerminalProgress,
} from './device-auth/terminal-progress';
import { TenantConnectionResolver } from './tenant-connection';
import { PrismaTenantDirectory } from './tenant-directory';
import {
  TENANT_CLIENT_CACHE_OPTIONS,
  TenantPrismaService,
} from './tenant-prisma.service';
import { UserAuthService } from './user-auth/user-auth.service';
import { PrismaUserRegistry } from './user-auth/user-registry';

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
 * 1. `AccessTokenGuard` (global) valida el JWT de la caja o de la persona y
 *    pone el tenant, y el dispositivo o el usuario, en el contexto de
 *    nestjs-cls (regla 8). Lo marcado con `@Public()` no exige token.
 * 2. `DeviceAuthService` empareja cajas y les da token; `DeviceAccessGate`
 *    le dice al sync si la caja sigue habilitada; `UserAuthService`
 *    hace el login de app-admin. Ambos firman con el mismo `AccessTokenSigner`.
 * 3. `TenantPrismaService` entrega el cliente de la base de ese tenant; la
 *    cadena sale del plano de control (`ControlPlaneTenantResolver`).
 *
 * Variables: CONTROL_PLANE_DATABASE_URL, TENANT_SECRETS_KEYS,
 * TENANT_SECRETS_ACTIVE_KEY, ACCESS_TOKEN_KEYS y ACCESS_TOKEN_ACTIVE_KEY.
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
      provide: ACCESS_TOKEN_SIGNER,
      useFactory: () => accessTokenSignerFromEnv(process.env),
    },
    {
      provide: DeviceAuthService,
      inject: [CONTROL_PLANE_PRISMA, ACCESS_TOKEN_SIGNER, TerminalProgress],
      useFactory: (
        controlPlane: ControlPlanePrismaClient,
        signer: AccessTokenSigner,
        progress: TerminalProgress,
      ) =>
        // Al emparejar: ¿la base local va atrás de lo recibido? (regla 6)
        new DeviceAuthService(
          new PrismaDeviceRegistry(controlPlane),
          signer,
          progress,
        ),
    },
    {
      // Mayor localSeq recibido por terminal: al emparejar y en cada sync.
      provide: TerminalProgress,
      inject: [TenantPrismaService],
      useFactory: (tenants: TenantPrismaService) =>
        new PrismaTerminalProgress(tenants),
    },
    {
      // Revocación y suspensión en el sync, sin esperar a que venza el token.
      provide: DeviceAccessGate,
      inject: [CONTROL_PLANE_PRISMA],
      useFactory: (controlPlane: ControlPlanePrismaClient) =>
        new DeviceAccessGate(new PrismaDeviceRegistry(controlPlane)),
    },
    {
      provide: UserAuthService,
      inject: [CONTROL_PLANE_PRISMA, ACCESS_TOKEN_SIGNER],
      useFactory: (
        controlPlane: ControlPlanePrismaClient,
        signer: AccessTokenSigner,
      ) => new UserAuthService(new PrismaUserRegistry(controlPlane), signer),
    },
    { provide: APP_GUARD, useClass: AccessTokenGuard },
  ],
  exports: [
    TenantPrismaService,
    DeviceAuthService,
    DeviceAccessGate,
    TerminalProgress,
    UserAuthService,
  ],
})
export class TenancyModule {}
