// Solo para pruebas y el arnés de la prueba de concepto (Node): abre una base
// local con `node:sqlite` y las migraciones reales del disco. No forma parte
// de la librería (que es agnóstica); se importa como
// `@mt-pos/pos-local-db/testing`.
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  LOCAL_MIGRATION_FILES,
  configureConnection,
  runLocalMigrations,
  type LocalMigration,
} from '../lib/migrations';
import {
  syncDriverAsAsync,
  type AsyncSqliteDriver,
} from '../lib/async-sqlite-driver';
import type { SqliteDriver } from '../lib/sqlite-driver';
import {
  AsyncSqliteLocalDatabase,
  SqliteLocalDatabase,
  type SqliteLocalDatabaseOptions,
  type TransactionContextTracker,
} from '../lib/sqlite-local-database';

/**
 * Rastreador de contexto con AsyncLocalStorage (Node y Electron): detecta una
 * transacción anidada de inmediato. Es el que debe usar el adaptador real.
 */
export function createAsyncContextTracker(): TransactionContextTracker {
  const storage = new AsyncLocalStorage<true>();
  return {
    run: (fn) => storage.run(true, fn),
    isActive: () => storage.getStore() === true,
  };
}

const MIGRATIONS_DIR = join(import.meta.dirname, '../../migrations');

/** Migraciones locales leídas del disco, en orden. */
export function loadLocalMigrations(dir = MIGRATIONS_DIR): LocalMigration[] {
  return LOCAL_MIGRATION_FILES.map(({ version, file }) => ({
    version,
    sql: readFileSync(join(dir, file), 'utf8'),
  }));
}

/**
 * Driver asíncrono «como Android»: cada operación cede el bucle de eventos
 * antes de ejecutarse, como el puente nativo de `@capacitor-community/sqlite`.
 * Así, el código que olvida un `await` o intercala trabajo entre sentencias
 * se comporta como en el teléfono. `delayMs` simula un puente lento.
 */
export function bridgedAsyncDriver(
  driver: SqliteDriver,
  delayMs = 0,
): AsyncSqliteDriver {
  const inner = syncDriverAsAsync(driver);
  const hop = () => new Promise<void>((r) => setTimeout(r, delayMs));
  return {
    exec: async (sql) => {
      await hop();
      await inner.exec(sql);
    },
    run: async (sql, params) => {
      await hop();
      await inner.run(sql, params);
    },
    all: async (sql, params) => {
      await hop();
      return inner.all(sql, params);
    },
    begin: async () => {
      await hop();
      await inner.begin();
    },
    commit: async () => {
      await hop();
      await inner.commit();
    },
    rollback: async () => {
      await hop();
      await inner.rollback();
    },
  };
}

/**
 * ¿Las pruebas usan el adaptador asíncrono de Android? Con
 * `POS_LOCAL_DB_ASYNC=1`, `openNodeLocalDatabase` lo devuelve en lugar del
 * síncrono, para correr cualquier suite de la caja contra él.
 */
const ASYNC_BY_DEFAULT = process.env['POS_LOCAL_DB_ASYNC'] === '1';

export interface NodeLocalDatabase {
  readonly db: AsyncSqliteLocalDatabase;
  /** Acceso directo al driver, para preparar y verificar datos en pruebas. */
  readonly raw: DatabaseSync;
}

/**
 * Base local lista para usar: `:memory:` por defecto, o un archivo (el arnés
 * de la prueba offline usa uno por caja).
 */
export function openNodeLocalDatabase(
  path = ':memory:',
  options: Partial<SqliteLocalDatabaseOptions> & {
    /** Adaptador asíncrono como en Android (sin rastreador de contexto). */
    readonly asyncDriver?: boolean;
    readonly bridgeDelayMs?: number;
  } = {},
): NodeLocalDatabase {
  const raw = new DatabaseSync(path);
  const driver = raw as unknown as SqliteDriver;
  configureConnection(driver);
  runLocalMigrations(driver, loadLocalMigrations());
  const { asyncDriver = ASYNC_BY_DEFAULT, bridgeDelayMs, ...rest } = options;
  if (asyncDriver) {
    // En el WebView no hay AsyncLocalStorage: sin rastreador, como Android.
    return {
      db: new AsyncSqliteLocalDatabase(
        bridgedAsyncDriver(driver, bridgeDelayMs),
        { ...rest, contextTracker: undefined },
      ),
      raw,
    };
  }
  return {
    db: new SqliteLocalDatabase(driver, {
      contextTracker: createAsyncContextTracker(),
      ...rest,
    }),
    raw,
  };
}

/**
 * Usuario de la caja con un rol propio, como si hubiera llegado por syncPull
 * (pruebas). `rules` son reglas crudas de CASL (p. ej. `SYSTEM_ROLES.cajero`
 * de libs/shared/authz); `pinHash` es opcional.
 */
export function seedPosUser(
  raw: DatabaseSync,
  user: {
    readonly id: string;
    readonly name: string;
    readonly rules: readonly unknown[];
    readonly pinHash?: string | null;
    readonly active?: boolean;
  },
): void {
  const roleId = `rol-${user.id}`;
  raw
    .prepare(
      'INSERT INTO pos_user (id, name, pin_hash, active) VALUES (?, ?, ?, ?)',
    )
    .run(
      user.id,
      user.name,
      user.pinHash ?? null,
      user.active === false ? 0 : 1,
    );
  raw
    .prepare('INSERT INTO pos_role (id, name, rules) VALUES (?, ?, ?)')
    .run(roleId, `rol de ${user.name}`, JSON.stringify(user.rules));
  raw
    .prepare('INSERT INTO pos_user_role (user_id, role_id) VALUES (?, ?)')
    .run(user.id, roleId);
}
