/**
 * Arranque del sync en el proceso principal: base local cifrada, credencial
 * en `safeStorage`, `SyncRunner` en segundo plano (docs/arquitectura.md §5).
 *
 * Nada de esto condiciona la venta (regla 1): si el servidor no está
 * configurado o no responde, los eventos esperan en el outbox. Si la base
 * local no abre, se informa y no se crea otra (offline.md §6).
 */
import { join } from 'node:path';
import {
  type FetchLike,
  type LocalDatabase,
  SyncRunner,
} from '@mt-pos/pos-sync';
import {
  getOrCreateDatabaseKey,
  type SecretStorage,
} from '../local-db/database-key';
import {
  type DesktopLocalDatabase,
  openEncryptedLocalDatabase,
} from '../local-db/open-local-database';
import { resolveGraphqlUrl } from './backend-endpoint';
import { SafeStorageDeviceCredentialStore } from './device-credential-store';
import { type DesktopSyncService, unavailableSync } from './sync-ipc';

export interface DesktopSyncOptions {
  /** Carpeta de datos de la caja (`app.getPath('userData')`). */
  readonly dataDir: string;
  /** Carpeta con los .sql de las migraciones locales (copiados al build). */
  readonly migrationsDir: string;
  readonly storage: SecretStorage;
  readonly isPackaged: boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly appVersion: string;
  /**
   * Entre intentos con la credencial rechazada (5 min por defecto). Solo las
   * pruebas lo acortan.
   */
  readonly rejectedRetryMs?: number;
}

export interface DesktopSync {
  readonly service: DesktopSyncService;
  /** Base local abierta, para la cola de impresión; `null` si no abrió. */
  readonly db: LocalDatabase | null;
  /** Espera el ciclo en curso y cierra la base local. */
  stop(): Promise<void>;
}

export async function startDesktopSync(
  options: DesktopSyncOptions,
): Promise<DesktopSync> {
  const dbPath = join(options.dataDir, 'caja.db');
  let local: DesktopLocalDatabase;
  try {
    const keyHex = await getOrCreateDatabaseKey({
      keyFile: join(options.dataDir, 'caja.key'),
      databaseFile: dbPath,
      storage: options.storage,
    });
    local = openEncryptedLocalDatabase({
      path: dbPath,
      keyHex,
      migrationsDir: options.migrationsDir,
    });
  } catch (error) {
    console.error('[sync] la base local no abrió:', error);
    return {
      service: unavailableSync('local-db'),
      db: null,
      stop: async () => undefined,
    };
  }

  let url: URL | null;
  try {
    url = resolveGraphqlUrl({
      isPackaged: options.isPackaged,
      envUrl: options.env['POS_BACKEND_URL'],
      configFile: join(options.dataDir, 'backend.json'),
    });
  } catch (error) {
    console.error('[sync] configuración del servidor inválida:', error);
    url = null;
  }
  if (!url) {
    return {
      service: unavailableSync('not-configured'),
      db: local.db,
      stop: async () => local.close(),
    };
  }

  const runner = new SyncRunner({
    db: local.db,
    store: new SafeStorageDeviceCredentialStore(
      join(options.dataDir, 'device.cred'),
      options.storage,
    ),
    endpoint: {
      url: url.href,
      // `fetch` de Node, con la firma estrecha que pide pos-sync.
      fetch: fetch as unknown as FetchLike,
      timeoutMs: 30_000,
    },
    platform: 'windows',
    appVersion: options.appVersion,
    rejectedRetryMs: options.rejectedRetryMs,
    schedule: (run, ms) => {
      const handle = setTimeout(run, ms);
      // El ciclo de sync no mantiene viva la app al cerrarse.
      handle.unref();
      return { cancel: () => clearTimeout(handle) };
    },
  });
  runner.start();
  return {
    service: {
      status: () => runner.status(),
      pair: (code) => runner.pair(code),
    },
    db: local.db,
    stop: async () => {
      await runner.stop();
      local.close();
    },
  };
}
