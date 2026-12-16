import type { SqlValue } from '@mt-pos/pos-sync';
import type { SqliteDriver } from './sqlite-driver';

/**
 * Lo mínimo que el adaptador necesita de un driver de SQLite asíncrono. Lo
 * cumple `@capacitor-community/sqlite` en Android (`libs/pos/mobile-runtime`)
 * y, envuelto, cualquier `SqliteDriver` síncrono (`syncDriverAsAsync`).
 *
 * El adaptador es el único que abre y cierra transacciones (contrato de
 * `LocalDatabase`, punto 3): `run`, `all` y `exec` nunca abren una propia.
 * En el plugin de Capacitor eso es usar solo `query`, que no abre ninguna
 * (`run` y `execute` abren la suya por defecto): si no, cada sentencia se
 * confirmaría sola y la venta podría quedar sin su evento en el outbox
 * (regla 4).
 */
export interface AsyncSqliteDriver {
  /** Una o varias sentencias sin parámetros (migraciones, PRAGMA). */
  exec(sql: string): Promise<void>;
  /** Una sentencia con parámetros, sin leer filas. */
  run(sql: string, params: readonly SqlValue[]): Promise<void>;
  /** Una sentencia con parámetros que devuelve filas (SELECT o RETURNING). */
  all(sql: string, params: readonly SqlValue[]): Promise<unknown[]>;
  begin(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
}

/** Un driver síncrono visto como asíncrono (Node, Electron, pruebas). */
export function syncDriverAsAsync(driver: SqliteDriver): AsyncSqliteDriver {
  return {
    exec: async (sql) => {
      driver.exec(sql);
    },
    run: async (sql, params) => {
      driver.prepare(sql).run(...params);
    },
    all: async (sql, params) => driver.prepare(sql).all(...params),
    begin: async () => {
      driver.exec('BEGIN IMMEDIATE');
    },
    commit: async () => {
      driver.exec('COMMIT');
    },
    rollback: async () => {
      driver.exec('ROLLBACK');
    },
  };
}
