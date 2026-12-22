/**
 * Arranque de la caja Android: base local cifrada, credencial en el Keystore,
 * `SyncRunner` con HTTP nativo y el mismo `SyncBridge` que el preload de
 * Electron deja en `window` (docs/arquitectura.md §5). La interfaz no cambia:
 * pregunta el estado y manda el código de emparejamiento.
 *
 * En Android no hay proceso principal: todo corre en el WebView, pero solo
 * este módulo toca la base, la credencial y la red. Angular sigue viendo
 * únicamente el puente.
 *
 * Nada de esto condiciona la venta (regla 1): si el servidor no está
 * configurado o no responde, los eventos esperan en el outbox. Si la base no
 * abre, se informa y no se crea otra.
 *
 * Límite conocido: el ciclo corre con la app en primer plano; en segundo
 * plano Android congela el WebView y el sync sigue al volver.
 */
import { CapacitorHttp } from '@capacitor/core';
import type { AsyncSqliteLocalDatabase } from '@mt-pos/pos-local-db';
import {
  SYNC_BRIDGE_KEY,
  SyncRunner,
  type PairingResult,
  type SyncBridge,
  type SyncProblem,
  type SyncStatus,
} from '@mt-pos/pos-sync';
import { SecureStoragePlugin } from 'capacitor-secure-storage-plugin';
import { validateMobileBackendUrl } from './backend-url';
import { nativeFetch } from './native-fetch';
import { openMobileLocalDatabase } from './open-mobile-database';
import { SecureStorageDeviceCredentialStore } from './secure-storage-credential-store';

export interface MobileSyncOptions {
  /** URL GraphQL del servidor; `null` si este build no tiene servidor. */
  readonly backendUrl: string | null;
  readonly appVersion: string;
  /**
   * Lee un .sql de las migraciones locales. Por defecto, con `fetch` desde
   * `local-db-migrations/` (assets del build `mobile` de app-pos).
   */
  readonly loadMigration?: (file: string) => Promise<string>;
}

export interface MobileRuntime {
  readonly bridge: SyncBridge;
  /** La base local, o `null` si no abrió. */
  readonly db: Promise<AsyncSqliteLocalDatabase | null>;
  /** El ciclo de sync, o `null` sin base o sin servidor. */
  readonly runner: Promise<SyncRunner | null>;
}

const HTTP_TIMEOUT_MS = 30_000;

/**
 * Filas por página de `syncPull` en Android (el servidor da 500 por defecto).
 * Cada cambio son varias sentencias por el puente de Capacitor, y la página
 * entera va en una transacción de 10 s como máximo: con 500, un teléfono lento
 * y un catálogo grande podían no terminar nunca la primera descarga.
 */
export const MOBILE_PULL_PAGE_SIZE = 100;

async function loadMigrationAsset(file: string): Promise<string> {
  const response = await fetch(`local-db-migrations/${file}`);
  if (!response.ok) {
    throw new Error(`Falta la migración local ${file} en el build`);
  }
  return response.text();
}

/** Estado cuando la caja no puede sincronizar. */
function unavailable(problem: SyncProblem): SyncBridge {
  return {
    status: async (): Promise<SyncStatus> => ({
      paired: false,
      enrolled: false,
      ready: false,
      terminalId: null,
      pending: 0,
      needsReview: 0,
      lastSyncAt: null,
      online: false,
      problem,
    }),
    pair: async () => ({ ok: false, failure: 'UNAVAILABLE' }),
  };
}

async function start(options: MobileSyncOptions): Promise<{
  readonly bridge: SyncBridge;
  readonly db: AsyncSqliteLocalDatabase | null;
  readonly runner: SyncRunner | null;
}> {
  let db: AsyncSqliteLocalDatabase;
  try {
    db = (
      await openMobileLocalDatabase({
        loadMigration: options.loadMigration ?? loadMigrationAsset,
      })
    ).db;
  } catch (error) {
    console.error('[sync] la base local no abrió:', error);
    return { bridge: unavailable('local-db'), db: null, runner: null };
  }

  let url: URL | null = null;
  try {
    url = options.backendUrl
      ? validateMobileBackendUrl(options.backendUrl)
      : null;
  } catch (error) {
    console.error('[sync] configuración del servidor inválida:', error);
  }
  if (!url) {
    return { bridge: unavailable('not-configured'), db, runner: null };
  }

  const runner = new SyncRunner({
    db,
    store: new SecureStorageDeviceCredentialStore(SecureStoragePlugin),
    endpoint: {
      url: url.href,
      fetch: nativeFetch(CapacitorHttp, HTTP_TIMEOUT_MS),
      timeoutMs: HTTP_TIMEOUT_MS,
    },
    platform: 'android',
    appVersion: options.appVersion,
    pullPageSize: MOBILE_PULL_PAGE_SIZE,
    schedule: (run, ms) => {
      const handle = setTimeout(run, ms);
      return { cancel: () => clearTimeout(handle) };
    },
  });
  runner.start();
  return {
    bridge: {
      status: () => runner.status(),
      pair: async (code): Promise<PairingResult> => {
        try {
          return await runner.pair(code);
        } catch (error) {
          console.error('[sync] emparejamiento', error);
          return { ok: false, failure: 'SERVER' };
        }
      },
    },
    db,
    runner,
  };
}

/**
 * Arranca la caja y deja el puente en `window[SYNC_BRIDGE_KEY]` enseguida:
 * mientras la base abre, el puente espera. Se llama una vez, antes de
 * arrancar Angular.
 */
export function startMobileSync(options: MobileSyncOptions): MobileRuntime {
  const started = start(options);
  const bridge: SyncBridge = {
    status: async () => (await started).bridge.status(),
    pair: async (code) => (await started).bridge.pair(code),
  };
  (window as Window & { [SYNC_BRIDGE_KEY]?: SyncBridge })[SYNC_BRIDGE_KEY] =
    bridge;
  return {
    bridge,
    db: started.then((s) => s.db),
    runner: started.then((s) => s.runner),
  };
}
