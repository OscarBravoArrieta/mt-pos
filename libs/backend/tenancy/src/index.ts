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
export {
  TENANT_DATA_CHECKS,
  checkFindings,
  type TenantDataCheck,
} from './lib/migrations/tenant-data-review';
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
// Autenticación (docs/arquitectura.md §5): guard global para cajas y personas.
export {
  AccessTokenGuard,
  DEVICE_ID_KEY,
  PLATFORM_USER_ID_KEY,
  Public,
  USER_ID_KEY,
} from './lib/access-token.guard';
// Caja: servicio de emparejamiento y token, y el comando `pair-device`.
export {
  DeviceAuthError,
  DeviceAuthService,
  issuePairingCode,
  PairingError,
  revokeDevice,
  type IssuedPairingCode,
  type PairingErrorCode,
  type RevokeDeviceInput,
  type RevokedDevice,
} from './lib/device-auth/device-auth.service';
export {
  issuePairingCodeFromEnv,
  revokeDeviceFromEnv,
  type PairDeviceInput,
} from './lib/device-auth/run-from-env';
// Mayor localSeq recibido de una terminal: base local desactualizada.
export {
  TERMINAL_MISMATCH_REASON_PREFIX,
  TerminalProgress,
} from './lib/device-auth/terminal-progress';
// Sync: ¿la caja puede sincronizar? (revocada, comercio suspendido).
export {
  DEVICE_ACCESS_TTL_MS,
  DeviceAccessGate,
  type DeviceAccess,
} from './lib/device-auth/device-access';
// Suspender y reactivar un comercio: el comando `set-tenant-status`.
export {
  SETTABLE_TENANT_STATUSES,
  TenantStatusError,
  type SetTenantStatusInput,
  type SettableTenantStatus,
  type TenantStatusErrorCode,
  type TenantStatusReport,
} from './lib/tenant-status/tenant-status';
export { setTenantStatusFromEnv } from './lib/tenant-status/run-from-env';
// Desbloquear una caja marcada como base vieja: el comando `clear-stale-base`.
export {
  ClearStaleBaseError,
  type ClearStaleBaseErrorCode,
  type ClearStaleBaseInput,
  type ClearStaleBaseReport,
} from './lib/stale-base/clear-stale-base';
export { clearStaleBaseFromEnv } from './lib/stale-base/run-from-env';
// Base de un comercio para comandos de soporte (p. ej. reconcile-stock).
export {
  forEachTenantDatabaseFromEnv,
  TenantDatabaseError,
  withTenantDatabaseFromEnv,
  type TenantDatabaseErrorCode,
  type TenantWorkResult,
} from './lib/tenant-database-from-env';
export { ACCESS_TOKEN_TTL_SECONDS } from './lib/access-token';
// Login de app-admin: servicio, errores y el comando `invite-user`.
export {
  BROWSER_SESSION_MS,
  PERSISTENT_SESSION_MS,
  UserAuthError,
  UserAuthService,
  type AuthResult,
  type IssuedRefreshToken,
} from './lib/user-auth/user-auth.service';
export {
  ACTIVATION_TTL_MS,
  InviteError,
  type InviteErrorCode,
  type InviteUserInput,
} from './lib/user-auth/invite-user';
export {
  inviteUserFromEnv,
  type InviteUserReport,
} from './lib/user-auth/run-from-env';
// PIN de la caja: el comando `set-pin` (soporte y pruebas).
export {
  SetPinError,
  setPinFromEnv,
  type SetPinErrorCode,
  type SetPinInput,
  type SetPinResult,
} from './lib/user-auth/set-pin';
