import type { AsyncSqliteDriver } from './async-sqlite-driver';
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
  { version: 9, file: '009-pos-initial-pull.sql' },
  { version: 10, file: '010-pos-sale-tax-unit.sql' },
  { version: 11, file: '011-pos-scale-formats-pending.sql' },
  { version: 12, file: '012-pos-pending-charge.sql' },
  { version: 13, file: '013-pos-stale-last-detection.sql' },
  { version: 14, file: '014-pos-print-queue.sql' },
  { version: 15, file: '015-pos-printers.sql' },
  { version: 16, file: '016-pos-print-job-label.sql' },
  { version: 17, file: '017-pos-drawer-openings.sql' },
  { version: 18, file: '018-pos-cash-shifts.sql' },
  { version: 19, file: '019-pos-cash-movements.sql' },
  { version: 20, file: '020-pos-sale-receipt.sql' },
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

/** Valida el orden y la versión de partida (común a las dos variantes). */
function pendingMigrations(
  migrations: readonly LocalMigration[],
  from: number,
): LocalMigration[] {
  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  sorted.forEach((m, i) => {
    if (m.version !== i + 1) {
      throw new Error(
        `Migraciones locales con huecos: se esperaba la ${i + 1} y llegó la ${m.version}`,
      );
    }
  });
  const latest = sorted.at(-1)?.version ?? 0;
  if (from > latest) {
    throw new Error(
      `La base local está en la versión ${from} y esta app solo conoce hasta la ${latest}`,
    );
  }
  return sorted.filter((m) => m.version > from);
}

/**
 * `runLocalMigrations` para un driver asíncrono (Android): mismas reglas,
 * cada migración en su transacción, versión en `PRAGMA user_version`.
 */
export async function runLocalMigrationsAsync(
  driver: AsyncSqliteDriver,
  migrations: readonly LocalMigration[],
): Promise<number[]> {
  const [row] = (await driver.all('PRAGMA user_version', [])) as {
    user_version: number;
  }[];
  const applied: number[] = [];
  for (const migration of pendingMigrations(
    migrations,
    row?.user_version ?? 0,
  )) {
    await driver.begin();
    try {
      await driver.exec(migration.sql);
      await driver.exec(`PRAGMA user_version = ${migration.version}`);
      await driver.commit();
    } catch (error) {
      try {
        await driver.rollback();
      } catch {
        // Se conserva el error original de la migración.
      }
      throw error;
    }
    applied.push(migration.version);
  }
  return applied;
}

/**
 * PRAGMA de conexión para un driver asíncrono: las llaves foráneas, igual
 * que en escritorio.
 *
 * Una sola sentencia a propósito: en Android, la reapertura revisa su señal
 * de vencimiento antes de llamar aquí (`mobile-connection.ts`), no entre
 * sentencias. Si se agrega otra, que esa reapertura la revise también entre
 * ellas, o una reapertura vencida podría configurar la conexión siguiente.
 */
export async function configureConnectionAsync(
  driver: AsyncSqliteDriver,
): Promise<void> {
  await driver.exec('PRAGMA foreign_keys = ON');
}
