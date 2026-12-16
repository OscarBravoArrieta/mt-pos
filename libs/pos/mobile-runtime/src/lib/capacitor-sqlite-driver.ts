/**
 * `AsyncSqliteDriver` sobre `@capacitor-community/sqlite` (Android, SQLCipher).
 *
 * Todas las sentencias pasan por `query`, que en Android entrega el SQL tal
 * cual a SQLite y devuelve las filas. `run` y `execute` del plugin no sirven
 * aquí:
 * - `run` reescribe el SQL: quita el `RETURNING` y lo emula releyendo la
 *   tabla, y convierte algunos DELETE en UPDATE. El consecutivo DIAN sale de
 *   un `UPDATE numbering_cursor … RETURNING` (regla 6).
 * - `execute` parte el script por `;\n`, borra lo que sigue a `--` aunque esté
 *   dentro de un literal y une las líneas con espacios.
 * Los scripts (migraciones) se parten con `splitSqlStatements`, que respeta
 * literales, comentarios y cuerpos de trigger.
 *
 * La transacción la abre y la cierra el adaptador (`AsyncSqliteLocalDatabase`)
 * con los métodos del plugin, que fijan la conexión al hilo del plugin: todas
 * las llamadas de Capacitor a un plugin corren en ese mismo hilo, en orden.
 */
import {
  splitSqlStatements,
  type AsyncSqliteDriver,
} from '@mt-pos/pos-local-db';
import type { SqlValue } from '@mt-pos/pos-sync';

/** Lo que el driver usa de `SQLiteDBConnection` del plugin. */
export interface CapacitorSqliteConnection {
  query(
    statement: string,
    values?: SqlValue[],
  ): Promise<{ values?: unknown[] }>;
  beginTransaction(): Promise<unknown>;
  commitTransaction(): Promise<unknown>;
  rollbackTransaction(): Promise<unknown>;
}

export function capacitorSqliteDriver(
  connection: CapacitorSqliteConnection,
): AsyncSqliteDriver {
  const all = async (sql: string, params: readonly SqlValue[]) => {
    const result = await connection.query(sql, [...params]);
    return result.values ?? [];
  };
  return {
    exec: async (sql) => {
      for (const statement of splitSqlStatements(sql)) {
        await connection.query(statement, []);
      }
    },
    run: async (sql, params) => {
      await all(sql, params);
    },
    all,
    begin: async () => {
      await connection.beginTransaction();
    },
    commit: async () => {
      await connection.commitTransaction();
    },
    rollback: async () => {
      await connection.rollbackTransaction();
    },
  };
}
