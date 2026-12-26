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

function fakeConnection(native: DatabaseSync): CapacitorSqliteConnection & {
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
