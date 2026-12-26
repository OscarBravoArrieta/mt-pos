import type { SqliteDriver } from './sqlite-driver';

/** Una migración local: número de versión y su SQL. */
export interface LocalMigration {
  readonly version: number;
  readonly sql: string;
}

/**
 * Archivos de migración de libs/pos/local-db/migrations, en orden. Cada
 * envoltorio los carga a su manera (Node: del disco; Android: como asset) y
 * los pasa a `runLocalMigrations`. Nunca se edita una migración ya publicada:
 * se agrega una nueva (regla 12, expand/contract).
 */
export const LOCAL_MIGRATION_FILES: readonly {
  readonly version: number;
  readonly file: string;
}[] = [
  { version: 1, file: 'local-sync.sql' },
  { version: 2, file: '002-pos-sales.sql' },
  { version: 3, file: '003-pos-sync-hardening.sql' },
  { version: 4, file: '004-pos-sync-pull.sql' },
  { version: 5, file: '005-pos-taxes.sql' },
  { version: 6, file: '006-pos-barcodes.sql' },
  { version: 7, file: '007-pos-users.sql' },
  { version: 8, file: '008-pos-stale-base.sql' },
];

/** PRAGMA de conexión: se fijan al abrir, fuera de cualquier transacción. */
export function configureConnection(driver: SqliteDriver): void {
  driver.exec('PRAGMA journal_mode = WAL');
  driver.exec('PRAGMA foreign_keys = ON');
  // Si otra conexión (otra ventana, un respaldo) tiene la base bloqueada,
  // esperar hasta 5 s en vez de fallar al instante con SQLITE_BUSY.
  driver.exec('PRAGMA busy_timeout = 5000');
}

function currentVersion(driver: SqliteDriver): number {
  const [row] = driver.prepare('PRAGMA user_version').all() as {
    user_version: number;
  }[];
  return row?.user_version ?? 0;
}

/**
 * Aplica las migraciones pendientes, cada una en su transacción, y deja la
 * versión en `PRAGMA user_version`. Una caja con una versión anterior de la
 * app no ejecuta migraciones que no conoce.
 * Devuelve las versiones aplicadas.
 */
export function runLocalMigrations(
  driver: SqliteDriver,
  migrations: readonly LocalMigration[],
): number[] {
  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  sorted.forEach((m, i) => {
    if (m.version !== i + 1) {
      throw new Error(
        `Migraciones locales con huecos: se esperaba la ${i + 1} y llegó la ${m.version}`,
      );
    }
  });
  const from = currentVersion(driver);
  const latest = sorted.at(-1)?.version ?? 0;
  if (from > latest) {
    // Base de una versión más nueva de la app (p. ej. se reinstaló una
    // anterior): no se toca. Seguir podría romper datos que esta versión no conoce.
    throw new Error(
      `La base local está en la versión ${from} y esta app solo conoce hasta la ${latest}`,
    );
  }
  const applied: number[] = [];
  for (const migration of sorted.filter((m) => m.version > from)) {
    driver.exec('BEGIN IMMEDIATE');
    try {
      driver.exec(migration.sql);
      driver.exec(`PRAGMA user_version = ${migration.version}`);
      driver.exec('COMMIT');
    } catch (error) {
      try {
        driver.exec('ROLLBACK');
      } catch {
        // Se conserva el error original de la migración.
      }
      throw error;
    }
    applied.push(migration.version);
  }
  return applied;
}
