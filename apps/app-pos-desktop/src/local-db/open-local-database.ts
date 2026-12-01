/**
 * Base local de la caja de escritorio: SQLite cifrado con SQLCipher
 * (docs/arquitectura.md §2) a través de better-sqlite3-multiple-ciphers.
 *
 * Corre en el proceso principal de Electron. Angular no toca la base: le
 * llega por IPC lo que necesite (como el hardware, regla 11).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import {
  LOCAL_MIGRATION_FILES,
  SqliteLocalDatabase,
  configureConnection,
  runLocalMigrations,
  type SqliteDriver,
  type TransactionContextTracker,
} from '@mt-pos/pos-local-db';

export interface OpenLocalDatabaseOptions {
  /** Archivo de la base. */
  readonly path: string;
  /** Llave de cifrado en hexadecimal (32 bytes). Ver database-key.ts. */
  readonly keyHex: string;
  /** Carpeta con los .sql de libs/pos/local-db/migrations (copiados al build). */
  readonly migrationsDir: string;
}

export interface DesktopLocalDatabase {
  readonly db: SqliteLocalDatabase;
  close(): void;
}

/** Detección de transacciones anidadas (contrato de LocalDatabase, punto 2). */
function createAsyncContextTracker(): TransactionContextTracker {
  const storage = new AsyncLocalStorage<true>();
  return {
    run: (fn) => storage.run(true, fn),
    isActive: () => storage.getStore() === true,
  };
}

export function openEncryptedLocalDatabase(
  options: OpenLocalDatabaseOptions,
): DesktopLocalDatabase {
  if (!/^[0-9a-f]{64}$/.test(options.keyHex)) {
    throw new Error(
      'La llave de la base local debe ser de 32 bytes en hexadecimal',
    );
  }
  const native = new Database(options.path);
  try {
    // Formato SQLCipher 4, con llave cruda de 32 bytes (sin derivación). En
    // Android, @capacitor-community/sqlite usa el mismo formato pero con frase
    // de paso derivada: un archivo de una plataforma no abre en la otra.
    // El cifrado se fija antes de cualquier otra sentencia.
    // Nunca abrir con { verbose: console.log }: escribiría este PRAGMA, con la
    // llave, en el log (regla 13).
    native.pragma("cipher = 'sqlcipher'");
    native.pragma('legacy = 4');
    native.pragma(`key = "x'${options.keyHex}'"`);
    // Con una llave equivocada, la primera lectura falla.
    native.prepare('SELECT count(*) FROM sqlite_master').get();

    const driver = native as unknown as SqliteDriver;
    configureConnection(driver);
    runLocalMigrations(
      driver,
      LOCAL_MIGRATION_FILES.map(({ version, file }) => ({
        version,
        sql: readFileSync(join(options.migrationsDir, file), 'utf8'),
      })),
    );
    return {
      db: new SqliteLocalDatabase(driver, {
        contextTracker: createAsyncContextTracker(),
      }),
      close: () => native.close(),
    };
  } catch (error) {
    native.close();
    throw error;
  }
}
