import {
  TRANSACTION_CONTROL,
  type LocalDatabase,
  type LocalTransaction,
  type SqlRow,
  type SqlValue,
} from '@mt-pos/pos-sync';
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
 * Adaptador de `LocalDatabase` sobre un driver síncrono de SQLite. Cumple el
 * contrato de libs/pos/sync/src/lib/local-database.ts:
 *
 * 1. Un `tx` nuevo por transacción, cerrado al terminar.
 * 2. Transacciones en serie (cola). Una transacción anidada falla de
 *    inmediato si hay `contextTracker`. Sin él, la corta el tiempo máximo y las
 *    transacciones encoladas mientras estaba abierta se rechazan: una anidada
 *    nunca confirma su parte después del rollback de la externa.
 * 3. Solo el adaptador emite BEGIN/COMMIT/ROLLBACK.
 * 4. Decimales como TEXT: el adaptador no convierte nada.
 */
export class SqliteLocalDatabase implements LocalDatabase {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly options: SqliteLocalDatabaseOptions;
  /** Transacción abierta en este momento (para saber quién se encoló durante ella). */
  private running: number | null = null;
  private nextId = 1;
  /** Transacciones que vencieron por tiempo. */
  private readonly timedOut = new Set<number>();

  constructor(
    private readonly driver: SqliteDriver,
    options: Partial<SqliteLocalDatabaseOptions> = {},
  ) {
    this.options = { ...DEFAULTS, ...options };
  }

  transaction<T>(work: (tx: LocalTransaction) => Promise<T>): Promise<T> {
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
      return this.runTransaction(work);
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async runTransaction<T>(
    work: (tx: LocalTransaction) => Promise<T>,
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
    const tx: LocalTransaction = {
      async execute(sql: string, params: readonly SqlValue[]) {
        guard(sql);
        driver.prepare(sql).run(...params);
      },
      async query<R extends SqlRow = SqlRow>(
        sql: string,
        params: readonly SqlValue[],
      ) {
        guard(sql);
        return driver.prepare(sql).all(...params) as R[];
      },
    };

    driver.exec('BEGIN IMMEDIATE');
    let timer: unknown;
    try {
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
      const result = await Promise.race([pending, timeout]);
      open = false;
      driver.exec('COMMIT');
      return result;
    } catch (error) {
      open = false;
      if (error instanceof TransactionTimeoutError) this.timedOut.add(id);
      try {
        driver.exec('ROLLBACK');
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
