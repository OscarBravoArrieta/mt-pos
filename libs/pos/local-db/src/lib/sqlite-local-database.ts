import {
  TRANSACTION_CONTROL,
  type LocalDatabase,
  type LocalTransaction,
  type SqlRow,
  type SqlValue,
  type TransactionOptions,
} from '@mt-pos/pos-sync';
import {
  type AsyncSqliteDriver,
  syncDriverAsAsync,
} from './async-sqlite-driver';
import { clearHostTimeout, setHostTimeout } from './host-timers';
import type { SqliteDriver } from './sqlite-driver';

export interface SqliteLocalDatabaseOptions {
  /**
   * Tiempo máximo de una transacción. Si `work` no termina (p. ej. espera la
   * red o la impresora, o abre otra transacción dentro), se hace rollback y
   * se rechaza, para que la caja no se congele. Por defecto 10 s.
   */
  readonly transactionTimeoutMs: number;
  /**
   * Detecta si el código corre dentro de una transacción de esta base. Con él,
   * una transacción anidada falla de inmediato (`NestedTransactionError`).
   * En Node y Electron se arma con AsyncLocalStorage (ver
   * `@mt-pos/pos-local-db/testing`); el código agnóstico no puede importarlo.
   */
  readonly contextTracker?: TransactionContextTracker;
}

/** Marca de contexto asíncrono: «estoy dentro de una transacción». */
export interface TransactionContextTracker {
  run<T>(fn: () => T): T;
  isActive(): boolean;
}

const DEFAULTS: SqliteLocalDatabaseOptions = { transactionTimeoutMs: 10_000 };

export class TransactionTimeoutError extends Error {
  override readonly name = 'TransactionTimeoutError';
}

/** Se abrió una transacción dentro de otra (contrato, punto 2). */
export class NestedTransactionError extends Error {
  override readonly name = 'NestedTransactionError';
}

/**
 * La transacción se encoló mientras otra estaba abierta y esa otra venció: lo
 * más probable es que fuera una transacción anidada, así que no se ejecuta.
 */
export class TransactionAbortedError extends Error {
  override readonly name = 'TransactionAbortedError';
}

/**
 * Adaptador de `LocalDatabase` sobre un driver asíncrono de SQLite (Android:
 * `@capacitor-community/sqlite`). Es el núcleo común: `SqliteLocalDatabase`
 * lo usa con un driver síncrono envuelto. Cumple el contrato de
 * libs/pos/sync/src/lib/local-database.ts:
 *
 * 1. Un `tx` nuevo por transacción, cerrado al terminar.
 * 2. Transacciones en serie (cola). Una transacción anidada falla de
 *    inmediato si hay `contextTracker`. Sin él, la corta el tiempo máximo y las
 *    transacciones encoladas mientras estaba abierta se rechazan: una anidada
 *    nunca confirma su parte después del rollback de la externa. Salvo si la
 *    que venció era del sync (`background`), que nunca anida: entonces las
 *    encoladas corren (un cobro no cae porque una página de pull tardó).
 * 3. Solo el adaptador emite BEGIN/COMMIT/ROLLBACK.
 * 4. Decimales como TEXT: el adaptador no convierte nada.
 *
 * Las sentencias de un `tx` se ejecutan en el orden en que se piden, aunque
 * `work` no espere alguna. Antes del commit se esperan todas: si una falló,
 * rollback y se propaga su error (la venta no queda sin su evento).
 */
export class AsyncSqliteLocalDatabase implements LocalDatabase {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly options: SqliteLocalDatabaseOptions;
  /** Transacción abierta en este momento (para saber quién se encoló durante ella). */
  private running: number | null = null;
  private nextId = 1;
  /** Transacciones que vencieron por tiempo. */
  private readonly timedOut = new Set<number>();

  constructor(
    private readonly driver: AsyncSqliteDriver,
    options: Partial<SqliteLocalDatabaseOptions> = {},
  ) {
    this.options = { ...DEFAULTS, ...options };
  }

  transaction<T>(
    work: (tx: LocalTransaction) => Promise<T>,
    options: TransactionOptions = {},
  ): Promise<T> {
    if (this.options.contextTracker?.isActive()) {
      return Promise.reject(
        new NestedTransactionError('Se abrió una transacción dentro de otra'),
      );
    }
    const enqueuedDuring = this.running;
    const run = () => {
      if (enqueuedDuring !== null && this.timedOut.has(enqueuedDuring)) {
        return Promise.reject(
          new TransactionAbortedError(
            'Transacción encolada durante otra que venció; no se ejecuta',
          ),
        );
      }
      return this.runTransaction(work, options.background === true);
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async runTransaction<T>(
    work: (tx: LocalTransaction) => Promise<T>,
    background: boolean,
  ): Promise<T> {
    const id = this.nextId++;
    this.running = id;
    let open = true;
    const guard = (sql: string) => {
      if (!open) {
        throw new Error(
          'LocalTransaction cerrada: se usó después del commit o del rollback',
        );
      }
      if (TRANSACTION_CONTROL.test(sql)) {
        throw new Error('El control de la transacción es del adaptador');
      }
    };
    const driver = this.driver;
    // Cadena de las sentencias del tx: cada una corre al terminar la anterior.
    let chain: Promise<unknown> = Promise.resolve();
    // En un objeto: TS no ve las asignaciones hechas dentro de callbacks.
    const state: { failure: { error: unknown } | null } = { failure: null };
    const enqueue = <R>(op: () => Promise<R>): Promise<R> => {
      const next = chain.then(op);
      chain = next.then(
        () => undefined,
        (error: unknown) => {
          state.failure ??= { error };
        },
      );
      return next;
    };
    const tx: LocalTransaction = {
      execute(sql: string, params: readonly SqlValue[]) {
        try {
          guard(sql);
        } catch (error) {
          return Promise.reject(error);
        }
        return enqueue(() => driver.run(sql, params));
      },
      query<R extends SqlRow = SqlRow>(
        sql: string,
        params: readonly SqlValue[],
      ) {
        try {
          guard(sql);
        } catch (error) {
          return Promise.reject(error);
        }
        return enqueue(async () => (await driver.all(sql, params)) as R[]);
      },
    };
    // Antes del COMMIT: espera hasta que la cadena deje de crecer. Cada vuelta
    // cede un turno del bucle de eventos, para que corran las continuaciones
    // que `work` dejó sin `await` (p. ej. `tx.query(…).then(() =>
    // appendToOutbox(tx, …))`) y sus sentencias entren a la cadena y se
    // revisen. Después se cierra el `tx`: lo que llegue tarde lo rechaza
    // `guard` y nunca queda fuera de la transacción.
    const settle = async () => {
      let seen: Promise<unknown>;
      do {
        seen = chain;
        await seen;
        await new Promise<void>((resolve) => setHostTimeout(resolve, 0));
      } while (seen !== chain);
      open = false;
      if (state.failure) throw state.failure.error;
    };

    let timer: unknown;
    let begun = false;
    try {
      await driver.begin();
      begun = true;
      const timeout = new Promise<never>((_, reject) => {
        timer = setHostTimeout(
          () =>
            reject(
              new TransactionTimeoutError(
                `La transacción superó ${this.options.transactionTimeoutMs} ms`,
              ),
            ),
          this.options.transactionTimeoutMs,
        );
      });
      const tracker = this.options.contextTracker;
      const pending = tracker ? tracker.run(() => work(tx)) : work(tx);
      // Si vence el tiempo, `work` sigue corriendo: su fallo posterior (tx
      // cerrado) no debe quedar como rechazo sin manejar.
      pending.catch(() => undefined);
      const result = await Promise.race([
        pending.then(async (value) => {
          await settle();
          return value;
        }),
        timeout,
      ]);
      open = false;
      await driver.commit();
      return result;
    } catch (error) {
      open = false;
      // Una del sync no anida: las encoladas durante ella no son suyas.
      if (error instanceof TransactionTimeoutError && !background) {
        this.timedOut.add(id);
      }
      try {
        // La sentencia en vuelo termina antes del ROLLBACK: con un driver
        // asíncrono, si no, podría ejecutarse después y fuera de la
        // transacción. Si el BEGIN mismo falló, igual se intenta: el driver
        // pudo dejarla abierta a medias.
        if (begun) await chain;
        await driver.rollback();
      } catch {
        // Si el COMMIT ya cerró la transacción, no hay nada que deshacer;
        // se conserva el error original.
      }
      throw error;
    } finally {
      open = false;
      this.running = null;
      clearHostTimeout(timer);
    }
  }
}

/**
 * Adaptador de `LocalDatabase` sobre un driver síncrono de SQLite (Node,
 * Electron con SQLCipher, pruebas). Mismo comportamiento que
 * `AsyncSqliteLocalDatabase`.
 */
export class SqliteLocalDatabase extends AsyncSqliteLocalDatabase {
  constructor(
    driver: SqliteDriver,
    options: Partial<SqliteLocalDatabaseOptions> = {},
  ) {
    super(syncDriverAsAsync(driver), options);
  }
}
