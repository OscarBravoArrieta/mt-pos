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
import type { SqliteDriver } from '../lib/sqlite-driver';
import {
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

export interface NodeLocalDatabase {
  readonly db: SqliteLocalDatabase;
  /** Acceso directo al driver, para preparar y verificar datos en pruebas. */
  readonly raw: DatabaseSync;
}

/**
 * Base local lista para usar: `:memory:` por defecto, o un archivo (el arnés
 * de la prueba offline usa uno por caja).
 */
export function openNodeLocalDatabase(
  path = ':memory:',
  options: Partial<SqliteLocalDatabaseOptions> = {},
): NodeLocalDatabase {
  const raw = new DatabaseSync(path);
  const driver = raw as unknown as SqliteDriver;
  configureConnection(driver);
  runLocalMigrations(driver, loadLocalMigrations());
  return {
    db: new SqliteLocalDatabase(driver, {
      contextTracker: createAsyncContextTracker(),
      ...options,
    }),
    raw,
  };
}
