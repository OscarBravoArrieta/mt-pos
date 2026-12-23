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
 *
 * Límites de tiempo (docs/specs/dispositivos.md, revisión del PR #38): el de
 * la transacción del adaptador empieza después del BEGIN. Para que un puente
 * trabado no detenga la cola de la base, todo lo que el driver hace antes y
 * después de ella tiene su propio límite: `isTransactionActive`,
 * `beginTransaction`, `rollbackTransaction` y la reapertura. Si uno vence, la
 * conexión queda marcada como dañada y el siguiente BEGIN la reabre. El
 * COMMIT no tiene límite: si venciera, la venta podría confirmarse después de
 * informar que falló.
 *
 * Una reapertura vencida sigue corriendo en el lado nativo, y el plugin
 * identifica la conexión por su nombre, no por el objeto: si siguiera, podría
 * cerrar la conexión de la reapertura siguiente. Por eso cada reapertura
 * recibe una señal que se aborta al vencer, y `reopen` la revisa entre cada
 * llamada al plugin. Las llamadas del plugin corren en orden en su hilo: la
 * que estaba en vuelo termina antes de que empiece la siguiente reapertura.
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
  /** `call-timed-out`: una llamada al plugin o una reapertura venció. */
  readonly cause: 'commit-failed' | 'begin-failed' | 'call-timed-out';
  /** El error del BEGIN que llevó a reabrir. */
  readonly error?: unknown;
}

/** Una llamada al plugin no terminó a tiempo (el puente nativo no responde). */
export class BridgeTimeoutError extends Error {
  override readonly name: string = 'BridgeTimeoutError';
}

/** La reapertura no terminó a tiempo. */
export class ReopenTimeoutError extends BridgeTimeoutError {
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
    /**
     * Se aborta si la reapertura vence. Hay que revisar `signal.aborted`
     * antes de cada llamada al plugin y parar si es verdadero: una
     * reapertura vencida no debe tocar la conexión de la siguiente.
     */
    signal: AbortSignal,
  ) => Promise<CapacitorSqliteConnection>;
  /** Tiempo máximo para reabrir (10 s). */
  readonly reopenTimeoutMs?: number;
  /**
   * Tiempo máximo de `isTransactionActive`, `beginTransaction` y
   * `rollbackTransaction` (10 s). El COMMIT no tiene límite.
   */
  readonly callTimeoutMs?: number;
}

/** `work` o un `BridgeTimeoutError` (con `onTimeout`) si pasa de `ms`. */
async function withTimeout<T>(
  work: Promise<T>,
  ms: number,
  timeoutError: () => BridgeTimeoutError,
  onTimeout?: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Si vence, `work` sigue corriendo: su fallo posterior no queda sin manejar.
  work.catch(() => undefined);
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          onTimeout?.();
          reject(timeoutError());
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function capacitorSqliteDriver(
  initial: CapacitorSqliteConnection,
  options: CapacitorSqliteDriverOptions = {},
): AsyncSqliteDriver {
  let connection = initial;
  /** Falló un COMMIT: hay que confirmar que la transacción se cerró. */
  let commitFailed = false;
  /** Falló el ROLLBACK después, o una llamada venció: no es confiable. */
  let damaged = false;
  /** Por qué se reabrirá en el próximo BEGIN. */
  let pendingCause: ReopenReason['cause'] = 'commit-failed';
  const markTimedOut = () => {
    damaged = true;
    pendingCause = 'call-timed-out';
  };
  const callLimitMs = options.callTimeoutMs ?? 10_000;

  /** Una llamada al plugin con límite; si vence, la conexión queda dañada. */
  const call = <T>(name: string, work: () => Promise<T>): Promise<T> =>
    withTimeout(
      work(),
      callLimitMs,
      () =>
        new BridgeTimeoutError(
          `La base local no respondió a ${name} en ${callLimitMs} ms`,
        ),
      markTimedOut,
    );

  /**
   * ¿La conexión quedó con una transacción abierta (o no se sabe)? Si la
   * pregunta vence, lanza `BridgeTimeoutError` (la conexión ya quedó dañada):
   * reabrir ahora esperaría detrás de la misma llamada.
   */
  const stillInTransaction = async (): Promise<boolean> => {
    try {
      const active = await call('isTransactionActive', () =>
        connection.isTransactionActive(),
      );
      return active.result !== false;
    } catch (error) {
      if (error instanceof BridgeTimeoutError) throw error;
      return true;
    }
  };

  const recoverIfNeeded = async (): Promise<void> => {
    if (!commitFailed && !damaged) return;
    if (!damaged && !(await stillInTransaction())) {
      commitFailed = false;
      return;
    }
    await reopen({ cause: pendingCause });
  };

  const reopen = async (reason: ReopenReason): Promise<void> => {
    const open = options.reopen;
    if (!open) return;
    const limitMs = options.reopenTimeoutMs ?? 10_000;
    // Una por reapertura: la vencida queda abortada y no toca la siguiente.
    const controller = new AbortController();
    connection = await withTimeout(
      open(reason, controller.signal),
      limitMs,
      () => new ReopenTimeoutError(`La base local no se reabrió en ${limitMs} ms`),
      () => {
        controller.abort();
        // No se sabe en qué quedó la conexión: el BEGIN siguiente reabre.
        markTimedOut();
      },
    );
    commitFailed = false;
    damaged = false;
    pendingCause = 'commit-failed';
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
      const begin = () =>
        call('beginTransaction', () => connection.beginTransaction());
      try {
        await begin();
      } catch (error) {
        // Si el puente no responde, reabrir esperaría detrás de la misma
        // llamada: la conexión queda dañada y la reabre el BEGIN siguiente.
        if (!options.reopen || error instanceof BridgeTimeoutError) throw error;
        // La conexión no puede abrir una transacción: se reabre una vez.
        await reopen({ cause: 'begin-failed', error });
        await begin();
      }
    },
    commit: async () => {
      try {
        // Sin límite: un COMMIT vencido podría confirmar la venta después.
        await connection.commitTransaction();
      } catch (error) {
        commitFailed = true;
        throw error;
      }
    },
    rollback: async () => {
      // Tras una llamada vencida, el ROLLBACK esperaría detrás de ella; la
      // conexión ya está marcada y el BEGIN siguiente la reabre.
      if (damaged) {
        throw new Error('Conexión local dañada: se reabre en el próximo BEGIN');
      }
      try {
        await call('rollbackTransaction', () =>
          connection.rollbackTransaction(),
        );
      } catch (error) {
        if (error instanceof BridgeTimeoutError) throw error; // Ya dañada.
        // Tras un COMMIT fallido, un ROLLBACK que falla porque la transacción
        // ya se cerró no daña la conexión; se pregunta si sigue abierta. (El
        // plugin de Android no falla aquí: si su pila está vacía, no hace
        // nada; el BEGIN siguiente es el que descubre la transacción abierta.)
        if (commitFailed) {
          // Si la pregunta vence, la conexión ya quedó dañada.
          damaged = await stillInTransaction().catch(() => true);
        } else damaged = true;
        throw error;
      }
    },
  };
}
