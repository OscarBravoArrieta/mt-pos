// Caja Android (Capacitor): base local cifrada, credencial en el Keystore y
// sync con HTTP nativo, detrás del mismo `SyncBridge` que usa Electron.
export {
  capacitorSqliteDriver,
  type CapacitorSqliteConnection,
} from './lib/capacitor-sqlite-driver';
export {
  MobileBackendConfigError,
  validateMobileBackendUrl,
} from './lib/backend-url';
export { nativeFetch, type NativeHttp } from './lib/native-fetch';
export {
  MOBILE_DATABASE_NAME,
  MobileDatabaseError,
  openMobileLocalDatabase,
  type MobileLocalDatabase,
} from './lib/open-mobile-database';
export {
  DEVICE_CREDENTIAL_KEY,
  DeviceCredentialUnreadableError,
  SecureStorageDeviceCredentialStore,
  type SecureStorage,
} from './lib/secure-storage-credential-store';
export {
  startMobileSync,
  type MobileRuntime,
  type MobileSyncOptions,
} from './lib/mobile-sync';
