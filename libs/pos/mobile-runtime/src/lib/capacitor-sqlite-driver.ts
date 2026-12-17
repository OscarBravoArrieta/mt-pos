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
 *
 * Conexión dañada (docs/arquitectura.md §5, caja Android): si el COMMIT falla
 * (p. ej. disco lleno), el plugin cierra la transacción en un `finally` que
 * también puede fallar, y la conexión puede quedar con la transacción a
 * medias: cada venta siguiente fallaría con «Already in transaction» hasta
 * reiniciar la app (regla 1). Por eso, tras un COMMIT fallido, el siguiente
 * BEGIN pregunta si sigue abierta (`isTransactionActive`); si sigue, si no
 * se puede saber o si también falló el ROLLBACK, cierra y reabre la
 * conexión con `reopen` antes de empezar.
 *
 * Esa pregunta no basta: Android saca la transacción de su pila aunque el
 * COMMIT falle, y SQLite puede dejarla abierta (p. ej. con una llave foránea
 * diferida). El plugin responde «no hay transacción» y el BEGIN falla con
 * «cannot start a transaction within a transaction». Por eso, además, si el
 * BEGIN falla, se reabre la conexión y se intenta una vez más.
 *
 * Los datos no cambian: al cerrar la conexión, SQLite deshace lo que no se
 * confirmó. Si reabrir falla, el BEGIN falla con ese error y el siguiente lo
 * vuelve a intentar.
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
  isTransactionActive(): Promise<{ result?: boolean }>;
}

/** Por qué se reabre la conexión, para el registro. */
export interface ReopenReason {
  readonly cause: 'commit-failed' | 'begin-failed';
  /** El error del BEGIN que llevó a reabrir. */
  readonly error?: unknown;
}

/** La reapertura no terminó a tiempo (p. ej. el puente nativo no responde). */
export class ReopenTimeoutError extends Error {
  override readonly name = 'ReopenTimeoutError';
}

export interface CapacitorSqliteDriverOptions {
  /**
   * Cierra la conexión (el plugin deshace lo que tenga abierto) y abre otra,
   * lista para usar (llave verificada y PRAGMA aplicados). Sin ella, una
   * conexión dañada no se recupera.
   */
  readonly reopen?: (
    reason: ReopenReason,
  ) => Promise<CapacitorSqliteConnection>;
  /**
   * Tiempo máximo para reabrir (10 s). El de la transacción corre después
   * del BEGIN: sin este, un puente colgado detendría la cola de la base.
   */
  readonly reopenTimeoutMs?: number;
}

export function capacitorSqliteDriver(
  initial: CapacitorSqliteConnection,
  options: CapacitorSqliteDriverOptions = {},
): AsyncSqliteDriver {
  let connection = initial;
  /** Falló un COMMIT: hay que confirmar que la transacción se cerró. */
  let commitFailed = false;
  /** Falló el ROLLBACK después: la conexión no es confiable. */
  let damaged = false;

  /** ¿La conexión quedó con una transacción abierta (o no se sabe)? */
  const stillInTransaction = async (): Promise<boolean> => {
    try {
      return (await connection.isTransactionActive()).result !== false;
    } catch {
      return true;
    }
  };

  const recoverIfNeeded = async (): Promise<void> => {
    if (!commitFailed && !damaged) return;
    if (!damaged && !(await stillInTransaction())) {
      commitFailed = false;
      return;
    }
    await reopen({ cause: 'commit-failed' });
  };

  const reopen = async (reason: ReopenReason): Promise<void> => {
    const open = options.reopen;
    if (!open) return;
    const limitMs = options.reopenTimeoutMs ?? 10_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      connection = await Promise.race([
        open(reason),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new ReopenTimeoutError(
                  `La base local no se reabrió en ${limitMs} ms`,
                ),
              ),
            limitMs,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    commitFailed = false;
    damaged = false;
  };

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
      await recoverIfNeeded();
      try {
        await connection.beginTransaction();
      } catch (error) {
        if (!options.reopen) throw error;
        // La conexión no puede abrir una transacción: se reabre una vez.
        await reopen({ cause: 'begin-failed', error });
        await connection.beginTransaction();
      }
    },
    commit: async () => {
      try {
        await connection.commitTransaction();
      } catch (error) {
        commitFailed = true;
        throw error;
      }
    },
    rollback: async () => {
      try {
        await connection.rollbackTransaction();
      } catch (error) {
        // Tras un COMMIT fallido, un ROLLBACK que falla porque la transacción
        // ya se cerró no daña la conexión; se pregunta si sigue abierta. (El
        // plugin de Android no falla aquí: si su pila está vacía, no hace
        // nada; el BEGIN siguiente es el que descubre la transacción abierta.)
        if (commitFailed) damaged = await stillInTransaction();
        else damaged = true;
        throw error;
      }
    },
  };
}
