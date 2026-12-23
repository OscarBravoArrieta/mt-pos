// El driver de Android con una conexión falsa sobre node:sqlite que se
// comporta como `query` del plugin: una sola sentencia por llamada, el SQL
// tal cual, filas de vuelta (también de DML con RETURNING) y un salto del
// puente antes de cada operación. El plugin real se prueba en el emulador
// (tools/offline-poc/android-sync.ts).
import { DatabaseSync } from 'node:sqlite';
import {
  AsyncSqliteLocalDatabase,
  configureConnectionAsync,
  runLocalMigrationsAsync,
} from '@mt-pos/pos-local-db';
import { loadLocalMigrations } from '@mt-pos/pos-local-db/testing';
import { appendToOutbox, type SqlValue } from '@mt-pos/pos-sync';
import { newId } from '@mt-pos/shared-domain';
import {
  capacitorSqliteDriver,
  type CapacitorSqliteConnection,
} from './capacitor-sqlite-driver';

function fakeConnection(
  native: DatabaseSync,
  overrides: Partial<CapacitorSqliteConnection> = {},
): CapacitorSqliteConnection & {
  readonly statements: string[];
} {
  const statements: string[] = [];
  const hop = () => new Promise<void>((r) => setTimeout(r, 0));
  return {
    statements,
    query: async (statement: string, values: SqlValue[] = []) => {
      await hop();
      statements.push(statement);
      // `prepare` rechaza más de una sentencia, como el cursor de Android.
      return { values: native.prepare(statement).all(...values) };
    },
    beginTransaction: async () => {
      await hop();
      native.exec('BEGIN EXCLUSIVE');
    },
    commitTransaction: async () => {
      await hop();
      native.exec('COMMIT');
    },
    rollbackTransaction: async () => {
      await hop();
      native.exec('ROLLBACK');
    },
    isTransactionActive: async () => {
      await hop();
      return { result: native.isTransaction };
    },
    ...overrides,
  };
}

async function openDatabase() {
  const native = new DatabaseSync(':memory:');
  const connection = fakeConnection(native);
  const driver = capacitorSqliteDriver(connection);
  await configureConnectionAsync(driver);
  const applied = await runLocalMigrationsAsync(driver, loadLocalMigrations());
  return {
    native,
    connection,
    db: new AsyncSqliteLocalDatabase(driver),
    applied,
  };
}

describe('capacitorSqliteDriver', () => {
  it('aplica las migraciones reales sentencia por sentencia, con triggers', async () => {
    const { native, applied } = await openDatabase();
    expect(applied).toEqual(loadLocalMigrations().map((m) => m.version));
    const triggers = native
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'")
      .all()
      .map((r) => r['name']);
    expect(triggers).toContain('sale_no_update');
    expect(native.prepare('PRAGMA foreign_keys').get()?.['foreign_keys']).toBe(
      1,
    );
  });

  it('toma el consecutivo con UPDATE … RETURNING sin reescribir el SQL (regla 6)', async () => {
    const { db, connection } = await openDatabase();
    const rangeId = newId();
    await db.transaction((tx) =>
      tx.execute(
        `INSERT INTO numbering_cursor
           (numbering_range_id, document_type, prefix, range_to, next_number, valid_from, valid_to)
         VALUES (?, 'POS_EQUIVALENT', 'AND', 100, 7, '2026-01-01', '2027-12-31')`,
        [rangeId],
      ),
    );
    const take = `UPDATE numbering_cursor SET next_number = next_number + 1
       WHERE numbering_range_id = ? RETURNING next_number - 1 AS number, prefix`;
    const first = await db.transaction((tx) => tx.query(take, [rangeId]));
    const second = await db.transaction((tx) => tx.query(take, [rangeId]));
    expect(first).toEqual([{ number: 7, prefix: 'AND' }]);
    expect(second).toEqual([{ number: 8, prefix: 'AND' }]);
    expect(connection.statements).toContain(take);
  });

  it('una falla deshace la venta y su evento del outbox juntos (regla 4)', async () => {
    const { db, native } = await openDatabase();
    const terminalId = newId();
    const now = () => new Date('2026-12-15T15:00:00Z');
    await expect(
      db.transaction(async (tx) => {
        await appendToOutbox(
          tx,
          { terminalId, now },
          {
            eventType: 'SaleCompleted',
            aggregateType: 'Sale',
            aggregateId: newId(),
            payload: { ok: true },
          },
        );
        await tx.execute('INSERT INTO tabla_que_no_existe VALUES (1)', []);
      }),
    ).rejects.toThrow(/tabla_que_no_existe/);
    expect(native.prepare('SELECT COUNT(*) AS n FROM outbox').get()).toEqual({
      n: 0,
    });

    await db.transaction((tx) =>
      appendToOutbox(
        tx,
        { terminalId, now },
        {
          eventType: 'SaleCompleted',
          aggregateType: 'Sale',
          aggregateId: newId(),
          payload: { ok: true },
        },
      ),
    );
    expect(native.prepare('SELECT local_seq FROM outbox').all()).toEqual([
      { local_seq: 1 },
    ]);
  });

  it('las migraciones son idempotentes al reabrir', async () => {
    const native = new DatabaseSync(':memory:');
    const driver = capacitorSqliteDriver(fakeConnection(native));
    await runLocalMigrationsAsync(driver, loadLocalMigrations());
    expect(
      await runLocalMigrationsAsync(driver, loadLocalMigrations()),
    ).toEqual([]);
  });
});

describe('capacitorSqliteDriver tras un COMMIT fallido', () => {
  const terminalId = newId();
  const now = () => new Date('2026-12-16T15:00:00Z');
  /** Una «venta»: su evento en el outbox. */
  const sale = (db: AsyncSqliteLocalDatabase) =>
    db.transaction((tx) =>
      appendToOutbox(
        tx,
        { terminalId, now },
        {
          eventType: 'SaleCompleted',
          aggregateType: 'Sale',
          aggregateId: newId(),
          payload: { ok: true },
        },
      ),
    );
  const outboxSeqs = (native: DatabaseSync) =>
    native
      .prepare('SELECT local_seq FROM outbox ORDER BY local_seq')
      .all()
      .map((r) => r['local_seq']);
  const diskFull = () => new Error('database or disk is full (code 13)');

  /**
   * Base con migraciones y un driver cuyo COMMIT falla una vez según
   * `failure`. `reopen` cuenta las reaperturas: como el plugin al cerrar,
   * deshace lo abierto y entrega una conexión sana sobre la misma base.
   */
  async function setup(failure: {
    /** El COMMIT falla y deja la transacción abierta (si no, la cierra). */
    readonly leavesOpen: boolean;
    /** El ROLLBACK que sigue también falla. */
    readonly rollbackFails?: boolean;
    /** `isTransactionActive` falla. */
    readonly cannotAsk?: boolean;
    /** Reaperturas que fallan antes de una que funciona. */
    readonly reopenFailures?: number;
  }) {
    const native = new DatabaseSync(':memory:');
    let failNextCommit = false;
    let rollbackFailed = false;
    const reopens: string[] = [];
    let reopenFailures = failure.reopenFailures ?? 0;
    const damaged = fakeConnection(native, {
      commitTransaction: async () => {
        if (!failNextCommit) {
          native.exec('COMMIT');
          return;
        }
        failNextCommit = false;
        if (!failure.leavesOpen) native.exec('ROLLBACK');
        throw diskFull();
      },
      rollbackTransaction: async () => {
        if (failure.rollbackFails && !rollbackFailed) {
          rollbackFailed = true;
          throw new Error('Failed in rollbackTransaction');
        }
        native.exec('ROLLBACK');
      },
      ...(failure.cannotAsk
        ? {
            isTransactionActive: async () => {
              throw new Error('plugin sin respuesta');
            },
          }
        : {}),
    });
    const driver = capacitorSqliteDriver(damaged, {
      reopen: async () => {
        if (reopenFailures > 0) {
          reopenFailures--;
          reopens.push('falló');
          throw new Error('no se pudo abrir la base');
        }
        reopens.push('ok');
        if (native.isTransaction) native.exec('ROLLBACK');
        return fakeConnection(native);
      },
    });
    await configureConnectionAsync(driver);
    await runLocalMigrationsAsync(driver, loadLocalMigrations());
    const db = new AsyncSqliteLocalDatabase(driver);
    await sale(db);
    return {
      native,
      db,
      reopens,
      failCommit: () => {
        failNextCommit = true;
      },
    };
  }

  it('si el COMMIT cerró la transacción, la venta siguiente pasa sin reabrir', async () => {
    const { db, native, reopens, failCommit } = await setup({
      leavesOpen: false,
    });
    failCommit();
    await expect(sale(db)).rejects.toThrow(/disk is full/);
    await sale(db);
    expect(reopens).toEqual([]);
    // La venta fallida no dejó nada, ni su local_seq (sqlite_sequence también
    // se deshizo): la siguiente toma el 2, sin hueco.
    expect(outboxSeqs(native)).toEqual([1, 2]);
  });

  it('si quedó abierta y el ROLLBACK la cierra, no reabre', async () => {
    const { db, native, reopens, failCommit } = await setup({
      leavesOpen: true,
    });
    failCommit();
    await expect(sale(db)).rejects.toThrow(/disk is full/);
    await sale(db);
    expect(reopens).toEqual([]);
    expect(outboxSeqs(native)).toHaveLength(2);
  });

  it('si quedó abierta y el ROLLBACK también falla, reabre y la venta siguiente pasa', async () => {
    const { db, native, reopens, failCommit } = await setup({
      leavesOpen: true,
      rollbackFails: true,
    });
    failCommit();
    await expect(sale(db)).rejects.toThrow(/disk is full/);
    expect(native.isTransaction).toBe(true);
    await sale(db);
    await sale(db);
    expect(reopens).toEqual(['ok']);
    // Lo no confirmado se deshizo al reabrir: solo quedan las confirmadas.
    expect(outboxSeqs(native)).toEqual([1, 2, 3]);
  });

  it('si no se puede saber si quedó abierta, reabre por si acaso', async () => {
    const { db, reopens, failCommit } = await setup({
      leavesOpen: false,
      cannotAsk: true,
    });
    failCommit();
    await expect(sale(db)).rejects.toThrow(/disk is full/);
    await sale(db);
    expect(reopens).toEqual(['ok']);
  });

  it('si reabrir falla, la venta falla con ese error y la siguiente lo intenta de nuevo', async () => {
    const { db, native, reopens, failCommit } = await setup({
      leavesOpen: true,
      rollbackFails: true,
      reopenFailures: 1,
    });
    failCommit();
    await expect(sale(db)).rejects.toThrow(/disk is full/);
    await expect(sale(db)).rejects.toThrow(/no se pudo abrir la base/);
    await sale(db);
    expect(reopens).toEqual(['falló', 'ok']);
    expect(outboxSeqs(native)).toHaveLength(2);
  });

  it('COMMIT rechazado por una llave foránea diferida, como en Android: la transacción sigue abierta en SQLite aunque el plugin diga que no; reabre y vende', async () => {
    const native = new DatabaseSync(':memory:');
    // Como SQLiteSession de Android: la pila de transacciones se vacía al
    // terminar, aunque el COMMIT falle; el plugin responde según esa pila.
    let androidInTransaction = false;
    const androidLike = (): CapacitorSqliteConnection =>
      fakeConnection(native, {
        beginTransaction: async () => {
          if (androidInTransaction) throw new Error('Already in transaction');
          native.exec('BEGIN EXCLUSIVE');
          androidInTransaction = true;
        },
        commitTransaction: async () => {
          try {
            native.exec('COMMIT');
          } finally {
            androidInTransaction = false;
          }
        },
        // Como el plugin: con la pila vacía no hace nada y no falla.
        rollbackTransaction: async () => {
          if (!androidInTransaction) return;
          androidInTransaction = false;
          native.exec('ROLLBACK');
        },
        isTransactionActive: async () => ({ result: androidInTransaction }),
      });
    const reopens: string[] = [];
    const driver = capacitorSqliteDriver(androidLike(), {
      reopen: async (reason) => {
        reopens.push(reason.cause);
        // Cerrar la conexión deshace lo que SQLite tenía abierto.
        if (native.isTransaction) native.exec('ROLLBACK');
        return androidLike();
      },
    });
    await configureConnectionAsync(driver);
    await runLocalMigrationsAsync(driver, loadLocalMigrations());
    const db = new AsyncSqliteLocalDatabase(driver);
    await sale(db);

    await expect(
      db.transaction(async (tx) => {
        await tx.execute('PRAGMA defer_foreign_keys = ON', []);
        await appendToOutbox(
          tx,
          { terminalId, now },
          {
            eventType: 'SaleCompleted',
            aggregateType: 'Sale',
            aggregateId: newId(),
            payload: { ok: true },
          },
        );
        // Línea de una venta que no existe: la llave falla al confirmar.
        await tx.execute(
          `INSERT INTO sale_line
             (id, sale_id, line_number, variant_id, description, quantity, unit_price, subtotal, tax_total, total)
           VALUES (?, ?, 1, ?, 'prueba', '1', '1.00', '1.00', '0.00', '1.00')`,
          [newId(), newId(), newId()],
        );
      }),
    ).rejects.toThrow(/FOREIGN KEY/);
    expect(native.isTransaction).toBe(true);

    await sale(db);
    // El plugin dice que no hay transacción: la descubre el BEGIN.
    expect(reopens).toEqual(['begin-failed']);
    expect(outboxSeqs(native)).toEqual([1, 2]);
  });

  it('una reapertura colgada falla por tiempo y no detiene la cola', async () => {
    const native = new DatabaseSync(':memory:');
    let hang = true;
    const driver = capacitorSqliteDriver(
      fakeConnection(native, {
        beginTransaction: async () => {
          throw new Error('cannot start a transaction within a transaction');
        },
      }),
      {
        reopenTimeoutMs: 50,
        reopen: () =>
          hang
            ? new Promise<never>(() => undefined)
            : Promise.resolve(fakeConnection(native)),
      },
    );
    await configureConnectionAsync(driver);
    const db = new AsyncSqliteLocalDatabase(driver);
    await expect(
      db.transaction((tx) => tx.query('SELECT 1', [])),
    ).rejects.toThrow(/no se reabrió en 50 ms/);
    hang = false;
    await expect(
      db.transaction((tx) => tx.query('SELECT 1 AS n', [])),
    ).resolves.toEqual([{ n: 1 }]);
  });

  it('un BEGIN colgado falla por tiempo, sin ROLLBACK que espere detrás, y el siguiente reabre', async () => {
    const native = new DatabaseSync(':memory:');
    let rollbacks = 0;
    const reopens: string[] = [];
    const driver = capacitorSqliteDriver(
      fakeConnection(native, {
        beginTransaction: () => new Promise<never>(() => undefined),
        rollbackTransaction: async () => {
          rollbacks++;
        },
      }),
      {
        callTimeoutMs: 50,
        reopen: async (reason) => {
          reopens.push(reason.cause);
          return fakeConnection(native);
        },
      },
    );
    const db = new AsyncSqliteLocalDatabase(driver);
    await expect(
      db.transaction((tx) => tx.query('SELECT 1', [])),
    ).rejects.toThrow(/no respondió a beginTransaction en 50 ms/);
    expect(rollbacks).toBe(0);
    await expect(
      db.transaction((tx) => tx.query('SELECT 1 AS n', [])),
    ).resolves.toEqual([{ n: 1 }]);
    expect(reopens).toEqual(['call-timed-out']);
  });

  it('un ROLLBACK colgado no detiene la cola: conserva el error original y el siguiente reabre', async () => {
    const native = new DatabaseSync(':memory:');
    const reopens: string[] = [];
    const driver = capacitorSqliteDriver(
      fakeConnection(native, {
        rollbackTransaction: () => new Promise<never>(() => undefined),
      }),
      {
        callTimeoutMs: 50,
        reopen: async (reason) => {
          reopens.push(reason.cause);
          // Cerrar la conexión deshace lo que SQLite tenía abierto.
          if (native.isTransaction) native.exec('ROLLBACK');
          return fakeConnection(native);
        },
      },
    );
    const db = new AsyncSqliteLocalDatabase(driver);
    await expect(
      db.transaction((tx) => tx.execute('SELECT * FROM no_existe', [])),
    ).rejects.toThrow(/no_existe/);
    await expect(
      db.transaction((tx) => tx.query('SELECT 1 AS n', [])),
    ).resolves.toEqual([{ n: 1 }]);
    expect(reopens).toEqual(['call-timed-out']);
  });

  it('si isTransactionActive vence tras un COMMIT fallido, no reabre detrás de la llamada trabada: lo hace el BEGIN siguiente', async () => {
    const native = new DatabaseSync(':memory:');
    let failNextCommit = true;
    let hangActive = true;
    const reopens: string[] = [];
    const driver = capacitorSqliteDriver(
      fakeConnection(native, {
        commitTransaction: async () => {
          if (!failNextCommit) {
            native.exec('COMMIT');
            return;
          }
          // Deja la transacción abierta: el ROLLBACK del adaptador la cierra
          // sin fallar, así que la pregunta queda para el BEGIN siguiente.
          failNextCommit = false;
          throw new Error('database or disk is full (code 13)');
        },
        isTransactionActive: () =>
          hangActive
            ? new Promise<never>(() => undefined)
            : Promise.resolve({ result: native.isTransaction }),
      }),
      {
        callTimeoutMs: 50,
        reopen: async (reason) => {
          reopens.push(reason.cause);
          return fakeConnection(native);
        },
      },
    );
    const db = new AsyncSqliteLocalDatabase(driver);
    const selectOne = () => db.transaction((tx) => tx.query('SELECT 1 AS n', []));
    await expect(selectOne()).rejects.toThrow(/disk is full/);
    await expect(selectOne()).rejects.toThrow(
      /no respondió a isTransactionActive en 50 ms/,
    );
    expect(reopens).toEqual([]);
    hangActive = false;
    await expect(selectOne()).resolves.toEqual([{ n: 1 }]);
    expect(reopens).toEqual(['call-timed-out']);
  });
});
