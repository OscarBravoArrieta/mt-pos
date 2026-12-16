// Contrato de LocalDatabase (libs/pos/sync/src/lib/local-database.ts) sobre el
// adaptador real, con node:sqlite y las migraciones locales del disco.
import { DatabaseSync } from 'node:sqlite';
import {
  SyncWorker,
  appendToOutbox,
  type LocalTransaction,
  type SyncTransport,
} from '@mt-pos/pos-sync';
import { newId } from '@mt-pos/shared-domain';
import { loadLocalMigrations, openNodeLocalDatabase } from '../testing';
import { configureConnection, runLocalMigrations } from './migrations';
import type { SqliteDriver } from './sqlite-driver';
import {
  NestedTransactionError,
  TransactionAbortedError,
  TransactionTimeoutError,
} from './sqlite-local-database';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function tables(raw: DatabaseSync): string[] {
  return (
    raw
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
      )
      .all() as { name: string }[]
  ).map((t) => t.name);
}

describe('migraciones locales', () => {
  it('aplica las migraciones en orden y deja la versión en user_version', () => {
    const raw = new DatabaseSync(':memory:');
    const driver = raw as unknown as SqliteDriver;
    configureConnection(driver);
    expect(runLocalMigrations(driver, loadLocalMigrations())).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ]);
    expect(raw.prepare('PRAGMA user_version').get()).toEqual({
      user_version: 8,
    });
    expect(tables(raw)).toEqual(
      expect.arrayContaining([
        'outbox',
        'numbering_cursor',
        'sale',
        'sale_line',
        'catalog_variant',
        'barcode',
        'scale_label_format',
        'pos_user',
        'pos_role',
        'pos_user_role',
        'pin_attempt',
      ]),
    );
    // Volver a correrlas no hace nada.
    expect(runLocalMigrations(driver, loadLocalMigrations())).toEqual([]);
  });

  it('la 5 vuelve a pedir todo el pull: la versión anterior ignoró los impuestos', () => {
    const raw = new DatabaseSync(':memory:');
    const driver = raw as unknown as SqliteDriver;
    configureConnection(driver);
    const all = loadLocalMigrations();
    runLocalMigrations(
      driver,
      all.filter((m) => m.version <= 4),
    );
    raw
      .prepare(
        'INSERT INTO sync_state (id, terminal_id, last_pulled_version) VALUES (1, ?, ?)',
      )
      .run('0193a3e0-0000-7000-8000-000000000001', 500);

    expect(runLocalMigrations(driver, all)).toEqual([5, 6, 7, 8]);
    expect(
      raw.prepare('SELECT last_pulled_version AS v FROM sync_state').get(),
    ).toEqual({ v: 0 });
  });

  it('la 6 vuelve a pedir todo el pull: la versión anterior ignoró los códigos', () => {
    const raw = new DatabaseSync(':memory:');
    const driver = raw as unknown as SqliteDriver;
    configureConnection(driver);
    const all = loadLocalMigrations();
    runLocalMigrations(
      driver,
      all.filter((m) => m.version <= 5),
    );
    raw
      .prepare(
        'INSERT INTO sync_state (id, terminal_id, last_pulled_version) VALUES (1, ?, ?)',
      )
      .run('0193a3e0-0000-7000-8000-000000000001', 700);

    expect(runLocalMigrations(driver, all)).toEqual([6, 7, 8]);
    expect(
      raw.prepare('SELECT last_pulled_version AS v FROM sync_state').get(),
    ).toEqual({ v: 0 });
  });

  it('la 7 vuelve a pedir todo el pull: la versión anterior ignoró los usuarios', () => {
    const raw = new DatabaseSync(':memory:');
    const driver = raw as unknown as SqliteDriver;
    configureConnection(driver);
    const all = loadLocalMigrations();
    runLocalMigrations(
      driver,
      all.filter((m) => m.version <= 6),
    );
    raw
      .prepare(
        'INSERT INTO sync_state (id, terminal_id, last_pulled_version) VALUES (1, ?, ?)',
      )
      .run('0193a3e0-0000-7000-8000-000000000001', 900);

    expect(runLocalMigrations(driver, all)).toEqual([7, 8]);
    expect(
      raw.prepare('SELECT last_pulled_version AS v FROM sync_state').get(),
    ).toEqual({ v: 0 });
  });

  it('la 8 solo agrega la marca de base vieja: conserva sync_state y no la marca', () => {
    const raw = new DatabaseSync(':memory:');
    const driver = raw as unknown as SqliteDriver;
    configureConnection(driver);
    const all = loadLocalMigrations();
    runLocalMigrations(
      driver,
      all.filter((m) => m.version <= 7),
    );
    raw
      .prepare(
        'INSERT INTO sync_state (id, terminal_id, last_pulled_version) VALUES (1, ?, ?)',
      )
      .run('0193a3e0-0000-7000-8000-000000000001', 900);

    expect(runLocalMigrations(driver, all)).toEqual([8]);
    expect(
      raw
        .prepare(
          'SELECT last_pulled_version AS v, stale_since, stale_local_seq, stale_server_seq FROM sync_state',
        )
        .get(),
    ).toEqual({
      v: 900,
      stale_since: null,
      stale_local_seq: null,
      stale_server_seq: null,
    });
  });

  it('una migración que falla no deja nada a medias ni sube la versión', () => {
    const raw = new DatabaseSync(':memory:');
    const driver = raw as unknown as SqliteDriver;
    const [first] = loadLocalMigrations();
    runLocalMigrations(driver, [first]);
    expect(() =>
      runLocalMigrations(driver, [
        first,
        {
          version: 2,
          sql: 'CREATE TABLE ok_parcial (id TEXT); CREATE TABLE roto (',
        },
      ]),
    ).toThrow();
    expect(raw.prepare('PRAGMA user_version').get()).toEqual({
      user_version: 1,
    });
    expect(tables(raw)).not.toContain('ok_parcial');
  });

  it('no toca una base de una versión más nueva de la app', () => {
    const raw = new DatabaseSync(':memory:');
    raw.exec('PRAGMA user_version = 99');
    expect(() =>
      runLocalMigrations(raw as unknown as SqliteDriver, loadLocalMigrations()),
    ).toThrow('versión 99');
  });

  it('rechaza una lista con huecos', () => {
    const raw = new DatabaseSync(':memory:');
    const [first, second] = loadLocalMigrations();
    expect(() =>
      runLocalMigrations(raw as unknown as SqliteDriver, [
        first,
        { ...second, version: 3 },
      ]),
    ).toThrow('huecos');
  });
});

describe('SqliteLocalDatabase: contrato de LocalDatabase', () => {
  const insertProbe = (tx: LocalTransaction, id: string) =>
    tx.execute(
      'INSERT INTO fiscal_incident (id, started_at, reason) VALUES (?, ?, ?)',
      [id, '2026-12-01T00:00:00Z', 'prueba'],
    );
  const probeIds = (raw: DatabaseSync) =>
    (
      raw.prepare('SELECT id FROM fiscal_incident ORDER BY id').all() as {
        id: string;
      }[]
    ).map((r) => r.id);

  it('1. un tx guardado no sirve después del commit ni del rollback', async () => {
    const { db } = openNodeLocalDatabase();
    let afterCommit: LocalTransaction | undefined;
    await db.transaction(async (tx) => {
      afterCommit = tx;
    });
    await expect(
      (afterCommit as LocalTransaction).query('SELECT 1', []),
    ).rejects.toThrow('cerrada');
    let afterRollback: LocalTransaction | undefined;
    await expect(
      db.transaction(async (tx) => {
        afterRollback = tx;
        throw new Error('falla');
      }),
    ).rejects.toThrow('falla');
    await expect(
      (afterRollback as LocalTransaction).execute('SELECT 1', []),
    ).rejects.toThrow('cerrada');
  });

  it('2. transacciones en serie: el rollback de una no se lleva la otra', async () => {
    const { db, raw } = openNodeLocalDatabase();
    const order: string[] = [];
    const a = db.transaction(async (tx) => {
      order.push('A:inicio');
      await insertProbe(tx, 'a');
      await sleep(20);
      order.push('A:fin');
      throw new Error('A falla');
    });
    const b = db.transaction(async (tx) => {
      order.push('B:inicio');
      await insertProbe(tx, 'b');
      order.push('B:fin');
    });
    await expect(a).rejects.toThrow('A falla');
    await b;
    expect(order).toEqual(['A:inicio', 'A:fin', 'B:inicio', 'B:fin']);
    expect(probeIds(raw)).toEqual(['b']);
  });

  it('3. el código de negocio no puede abrir ni cerrar transacciones', async () => {
    const { db } = openNodeLocalDatabase();
    for (const sql of ['COMMIT', '/* x */ ROLLBACK', 'SELECT 1; BEGIN']) {
      await expect(db.transaction((tx) => tx.query(sql, []))).rejects.toThrow(
        'adaptador',
      );
    }
  });

  it('una transacción que no termina vence, hace rollback y no congela la cola', async () => {
    const { db, raw } = openNodeLocalDatabase(':memory:', {
      transactionTimeoutMs: 50,
    });
    const stuck = db.transaction(async (tx) => {
      await insertProbe(tx, 'colgada');
      await new Promise(() => undefined); // p. ej. esperar la impresora
    });
    await expect(stuck).rejects.toBeInstanceOf(TransactionTimeoutError);
    await db.transaction((tx) => insertProbe(tx, 'siguiente'));
    expect(probeIds(raw)).toEqual(['siguiente']);
  });

  it('con rastreador de contexto, una transacción anidada falla de inmediato', async () => {
    const { db, raw } = openNodeLocalDatabase();
    await expect(
      db.transaction(async (tx) => {
        await insertProbe(tx, 'externa');
        await db.transaction((tx2) => insertProbe(tx2, 'anidada'));
      }),
    ).rejects.toBeInstanceOf(NestedTransactionError);
    expect(probeIds(raw)).toEqual([]);
  });

  it('sin rastreador, una anidada que escribe nunca confirma su parte tras el rollback de la externa', async () => {
    const { db, raw } = openNodeLocalDatabase(':memory:', {
      transactionTimeoutMs: 50,
      contextTracker: undefined,
    });
    let inner: Promise<unknown> | undefined;
    await expect(
      db.transaction(async (tx) => {
        await insertProbe(tx, 'venta');
        inner = db.transaction((tx2) => insertProbe(tx2, 'evento'));
        await inner;
      }),
    ).rejects.toBeInstanceOf(TransactionTimeoutError);
    await expect(inner).rejects.toBeInstanceOf(TransactionAbortedError);
    expect(probeIds(raw)).toEqual([]);
    // La base sigue usable.
    await db.transaction((tx) => insertProbe(tx, 'despues'));
    expect(probeIds(raw)).toEqual(['despues']);
  });

  it('regla 2: ventas, líneas y pagos no se pueden modificar ni borrar', async () => {
    const { db } = openNodeLocalDatabase();
    await db.transaction((tx) =>
      tx.execute(
        `INSERT INTO sale (id, cashier_id, subtotal, tax_total, total, document_type,
           document_prefix, document_number, numbering_range_id, is_contingency,
           occurred_at, outbox_event_id)
         VALUES ('s1', 'c', '1', '0', '1', 'POS_EQUIVALENT', 'P', 1, 'r', 0, 'x', 'e1')`,
        [],
      ),
    );
    await expect(
      db.transaction((tx) =>
        tx.execute("UPDATE sale SET total = '0' WHERE id = 's1'", []),
      ),
    ).rejects.toThrow('Hecho inmutable');
    await expect(
      db.transaction((tx) =>
        tx.execute("DELETE FROM sale WHERE id = 's1'", []),
      ),
    ).rejects.toThrow('Hecho inmutable');
  });

  it('los decimales se guardan y se leen como texto, sin pasar por number', async () => {
    const { db } = openNodeLocalDatabase();
    const rows = await db.transaction(async (tx) => {
      await tx.execute(
        'INSERT INTO catalog_variant (id, sku, name, price) VALUES (?, ?, ?, ?)',
        ['v1', 'SKU-1', 'Agua', '2380.10'],
      );
      return tx.query<{ price: string }>(
        'SELECT price FROM catalog_variant',
        [],
      );
    });
    expect(rows).toEqual([{ price: '2380.10' }]);
  });
});

describe('worker de sync sobre el adaptador real', () => {
  it('envía el outbox y aplica las respuestas con SqliteLocalDatabase', async () => {
    const { db, raw } = openNodeLocalDatabase();
    const terminalId = '0193a3e0-0000-7000-8000-00000000d001';
    const now = () => new Date('2026-12-01T15:00:00.000Z');
    await db.transaction(async (tx) => {
      for (let i = 0; i < 3; i++) {
        await appendToOutbox(
          tx,
          { terminalId, now },
          {
            eventType: 'SaleCompleted',
            aggregateType: 'Sale',
            aggregateId: newId(),
            payload: { i },
          },
        );
      }
    });
    const transport: SyncTransport = {
      serverInfo: async () => ({
        serverTime: now().toISOString(),
        serverProtocolMin: 1,
      }),
      push: async (req) => ({
        serverTime: now().toISOString(),
        serverProtocolMin: 1,
        results: req.events.map((e) => ({
          eventId: e.eventId,
          status: 'APPLIED' as const,
        })),
      }),
    };
    const total = await new SyncWorker(db, transport, {
      terminalId,
      appVersion: 'test',
      now,
    }).drain();
    expect(total).toMatchObject({ applied: 3 });
    expect(
      raw
        .prepare("SELECT COUNT(*) AS n FROM outbox WHERE status = 'APPLIED'")
        .get(),
    ).toEqual({ n: 3 });
  });
});
