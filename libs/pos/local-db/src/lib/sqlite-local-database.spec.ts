// Contrato de LocalDatabase (libs/pos/sync/src/lib/local-database.ts) sobre el
// adaptador real, con node:sqlite y las migraciones locales del disco.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  BACKGROUND_TRANSACTION,
  SyncWorker,
  appendToOutbox,
  type LocalTransaction,
  type SyncTransport,
} from '@mt-pos/pos-sync';
import { newId } from '@mt-pos/shared-domain';
import {
  bridgedAsyncDriver,
  loadLocalMigrations,
  openNodeLocalDatabase,
} from '../testing';
import {
  LOCAL_MIGRATION_FILES,
  configureConnection,
  configureConnectionAsync,
  runLocalMigrations,
  runLocalMigrationsAsync,
} from './migrations';
import type { SqliteDriver } from './sqlite-driver';
import { syncDriverAsAsync } from './async-sqlite-driver';
import {
  AsyncSqliteLocalDatabase,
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

/** Inserta una fila llenando las columnas obligatorias que no se indican. */
function insertInto(raw: DatabaseSync) {
  return (table: string, values: Record<string, string>) => {
    const row: Record<string, string | number> = { ...values };
    const columns = raw.prepare(`PRAGMA table_info(${table})`).all() as {
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
    }[];
    for (const c of columns) {
      if (c.notnull && c.dflt_value === null && !(c.name in row)) {
        row[c.name] = c.type === 'INTEGER' ? 1 : '1';
      }
    }
    const names = Object.keys(row);
    raw
      .prepare(
        `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
      )
      .run(...Object.values(row));
  };
}

describe('migraciones locales', () => {
  it('la lista de migraciones nombra todos los .sql de la carpeta, en orden', () => {
    // Un .sql nuevo que no se agregue a LOCAL_MIGRATION_FILES no corre en
    // ninguna plataforma (escritorio, Android y pruebas usan la lista).
    const dir = join(import.meta.dirname, '../../migrations');
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql'));
    expect(LOCAL_MIGRATION_FILES.map((m) => m.file).sort()).toEqual(
      [...files].sort(),
    );
    expect(LOCAL_MIGRATION_FILES.map((m) => m.version)).toEqual(
      LOCAL_MIGRATION_FILES.map((_, i) => i + 1),
    );
  });

  it('aplica las migraciones en orden y deja la versión en user_version', () => {
    const raw = new DatabaseSync(':memory:');
    const driver = raw as unknown as SqliteDriver;
    configureConnection(driver);
    expect(runLocalMigrations(driver, loadLocalMigrations())).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
    ]);
    expect(raw.prepare('PRAGMA user_version').get()).toEqual({
      user_version: 20,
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

  it('la 12 agrega pending_charge a una base que ya existía', () => {
    const raw = new DatabaseSync(':memory:');
    const driver = raw as unknown as SqliteDriver;
    configureConnection(driver);
    const all = loadLocalMigrations();
    runLocalMigrations(
      driver,
      all.filter((m) => m.version <= 11),
    );
    expect(tables(raw)).not.toContain('pending_charge');
    expect(runLocalMigrations(driver, all)).toEqual([
      12, 13, 14, 15, 16, 17, 18, 19, 20,
    ]);
    expect(tables(raw)).toContain('pending_charge');
  });

  it('la 18 agrega los turnos a una caja con ventas y aperturas del cajón', () => {
    const raw = new DatabaseSync(':memory:');
    const driver = raw as unknown as SqliteDriver;
    configureConnection(driver);
    const all = loadLocalMigrations();
    runLocalMigrations(
      driver,
      all.filter((m) => m.version <= 17),
    );
    const insert = insertInto(raw);
    insert('sale', { id: 'v1' });
    insert('sale_payment', { id: 'p1', sale_id: 'v1' });
    insert('drawer_opening', { id: 'a1', reason: 'GIVE_CHANGE' });

    expect(runLocalMigrations(driver, all)).toEqual([18, 19, 20]);
    for (const table of ['sale', 'drawer_opening']) {
      expect(raw.prepare(`SELECT id, shift_id FROM ${table}`).all()).toEqual([
        { id: table === 'sale' ? 'v1' : 'a1', shift_id: null },
      ]);
    }
    expect(raw.prepare('PRAGMA foreign_keys').get()).toEqual({
      foreign_keys: 1,
    });
    expect(raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(
      raw.prepare('SELECT cash_shifts_since AS s FROM sync_state').all(),
    ).toEqual([]);
  });

  it('la 20 conserva las ventas y los trabajos en cola', () => {
    const raw = new DatabaseSync(':memory:');
    const driver = raw as unknown as SqliteDriver;
    configureConnection(driver);
    const all = loadLocalMigrations();
    runLocalMigrations(
      driver,
      all.filter((m) => m.version <= 19),
    );
    const insert = insertInto(raw);
    insert('sale', { id: 'v1' });
    insert('sale_line', { id: 'l1', sale_id: 'v1' });
    insert('sale_line_tax', { id: 't1', sale_line_id: 'l1' });
    insert('sale_payment', { id: 'p1', sale_id: 'v1' });
    insert('print_job', { id: 'j1', kind: 'RECEIPT' });

    expect(runLocalMigrations(driver, all)).toEqual([20]);
    const one = (sql: string) => raw.prepare(sql).get();
    expect(one('SELECT id, price_includes_tax AS v FROM sale_line')).toEqual({
      id: 'l1',
      v: null,
    });
    expect(one('SELECT id, tax_name AS v FROM sale_line_tax')).toEqual({
      id: 't1',
      v: null,
    });
    expect(one('SELECT id, method_name AS v FROM sale_payment')).toEqual({
      id: 'p1',
      v: null,
    });
    expect(one('SELECT id, status, sale_id, is_copy FROM print_job')).toEqual({
      id: 'j1',
      status: 'PENDING',
      sale_id: null,
      is_copy: 0,
    });
    expect(raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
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

    expect(runLocalMigrations(driver, all)).toEqual([
      5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
    ]);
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

    expect(runLocalMigrations(driver, all)).toEqual([
      6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
    ]);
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

    expect(runLocalMigrations(driver, all)).toEqual([
      7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
    ]);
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

    expect(runLocalMigrations(driver, all)).toEqual([
      8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
    ]);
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

  it('la 9 da por descargada una caja ya enrolada, y no a una sin enrolar', () => {
    const migrateWith = (enrolled: boolean) => {
      const raw = new DatabaseSync(':memory:');
      const driver = raw as unknown as SqliteDriver;
      configureConnection(driver);
      const all = loadLocalMigrations();
      runLocalMigrations(
        driver,
        all.filter((m) => m.version <= 8),
      );
      raw
        .prepare(
          "INSERT INTO sync_state (id, terminal_id, last_pulled_version, last_sync_at) VALUES (1, ?, 300, '2026-12-17T10:00:00.000Z')",
        )
        .run('0193a3e0-0000-7000-8000-000000000001');
      if (enrolled) {
        raw
          .prepare(
            'INSERT INTO terminal_config (id, terminal_id, branch_id, warehouse_id) VALUES (1, ?, ?, ?)',
          )
          .run(
            '0193a3e0-0000-7000-8000-000000000001',
            '0193a3e0-0000-7000-8000-000000000002',
            '0193a3e0-0000-7000-8000-000000000003',
          );
      }
      expect(runLocalMigrations(driver, all)).toEqual([
        9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
      ]);
      return raw.prepare('SELECT initial_pull_at FROM sync_state').get();
    };
    // Vendía antes de la actualización: sigue vendiendo, aun sin red.
    expect(migrateWith(true)).toEqual({
      initial_pull_at: '2026-12-17T10:00:00.000Z',
    });
    expect(migrateWith(false)).toEqual({ initial_pull_at: null });
  });

  it('la 9 no da por descargada una caja que salta desde antes de la 5: le faltan los impuestos', () => {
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
        "INSERT INTO sync_state (id, terminal_id, last_pulled_version, last_sync_at) VALUES (1, ?, 300, '2026-12-11T10:00:00.000Z')",
      )
      .run('0193a3e0-0000-7000-8000-000000000001');
    raw
      .prepare(
        'INSERT INTO terminal_config (id, terminal_id, branch_id, warehouse_id) VALUES (1, ?, ?, ?)',
      )
      .run(
        '0193a3e0-0000-7000-8000-000000000001',
        '0193a3e0-0000-7000-8000-000000000002',
        '0193a3e0-0000-7000-8000-000000000003',
      );
    expect(runLocalMigrations(driver, all)).toEqual([
      5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
    ]);
    // La 5 pidió recargar desde 0: no vende hasta completar la recarga.
    expect(
      raw
        .prepare(
          'SELECT last_pulled_version AS v, initial_pull_at FROM sync_state',
        )
        .get(),
    ).toEqual({ v: 0, initial_pull_at: null });
  });

  it('la 9 da por descargada una caja que salta desde la 6 con impuestos, aunque la 7 pidió recargar desde 0', () => {
    const migrateWith = (withTaxes: boolean) => {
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
          "INSERT INTO sync_state (id, terminal_id, last_pulled_version, last_sync_at) VALUES (1, ?, 300, '2026-12-15T10:00:00.000Z')",
        )
        .run('0193a3e0-0000-7000-8000-000000000001');
      raw
        .prepare(
          'INSERT INTO terminal_config (id, terminal_id, branch_id, warehouse_id) VALUES (1, ?, ?, ?)',
        )
        .run(
          '0193a3e0-0000-7000-8000-000000000001',
          '0193a3e0-0000-7000-8000-000000000002',
          '0193a3e0-0000-7000-8000-000000000003',
        );
      if (withTaxes) {
        raw
          .prepare(
            "INSERT INTO tax_rate (id, tax_id, tax_code, kind, dian_tax_code, name, calculation, rate, valid_from) VALUES (?, ?, 'IVA', 'VAT', '01', 'IVA 19 %', 'PERCENT', '19.0000', '2017-01-01T00:00:00.000Z')",
          )
          .run(
            '0193a3e0-0000-7000-8000-000000000010',
            '0193a3e0-0000-7000-8000-000000000011',
          );
      }
      expect(runLocalMigrations(driver, all)).toEqual([
        7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
      ]);
      return raw
        .prepare(
          'SELECT last_pulled_version AS v, initial_pull_at FROM sync_state',
        )
        .get();
    };
    // Ya vendía con impuestos: la recarga de la 7 no la deja sin vender sin red.
    expect(migrateWith(true)).toEqual({
      v: 0,
      initial_pull_at: '2026-12-15T10:00:00.000Z',
    });
    // Sin tarifas no vende hasta completar la recarga.
    expect(migrateWith(false)).toEqual({ v: 0, initial_pull_at: null });
  });

  it('la 11 marca los formatos de báscula pendientes solo en una caja enrolada con recarga pendiente', () => {
    const migrateWith = (version: number) => {
      const raw = new DatabaseSync(':memory:');
      const driver = raw as unknown as SqliteDriver;
      configureConnection(driver);
      const all = loadLocalMigrations();
      runLocalMigrations(
        driver,
        all.filter((m) => m.version <= 10),
      );
      raw
        .prepare(
          'INSERT INTO sync_state (id, terminal_id, last_pulled_version) VALUES (1, ?, ?)',
        )
        .run('0193a3e0-0000-7000-8000-000000000001', version);
      raw
        .prepare(
          'INSERT INTO terminal_config (id, terminal_id, branch_id, warehouse_id) VALUES (1, ?, ?, ?)',
        )
        .run(
          '0193a3e0-0000-7000-8000-000000000001',
          '0193a3e0-0000-7000-8000-000000000002',
          '0193a3e0-0000-7000-8000-000000000003',
        );
      expect(runLocalMigrations(driver, all)).toEqual([
        11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
      ]);
      return (
        raw
          .prepare('SELECT scale_formats_pending_since AS p FROM sync_state')
          .get() as { p: string | null }
      ).p;
    };
    // A mitad de una recarga (quizá por cambio de sucursal): no lee etiquetas.
    expect(migrateWith(0)).not.toBeNull();
    expect(migrateWith(300)).toBeNull();
  });

  it('la variante asíncrona (Android) aplica lo mismo y es idempotente', async () => {
    const raw = new DatabaseSync(':memory:');
    const driver = bridgedAsyncDriver(raw as unknown as SqliteDriver);
    await configureConnectionAsync(driver);
    expect(
      await runLocalMigrationsAsync(driver, loadLocalMigrations()),
    ).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
    ]);
    expect(raw.prepare('PRAGMA user_version').get()).toEqual({
      user_version: 20,
    });
    expect(
      await runLocalMigrationsAsync(driver, loadLocalMigrations()),
    ).toEqual([]);
    // Una que falla no deja nada a medias.
    await expect(
      runLocalMigrationsAsync(driver, [
        ...loadLocalMigrations(),
        {
          version: LOCAL_MIGRATION_FILES.length + 1,
          sql: 'CREATE TABLE x (a); INSERT INTO nada VALUES (1);',
        },
      ]),
    ).rejects.toThrow('nada');
    expect(raw.prepare('PRAGMA user_version').get()).toEqual({
      user_version: 20,
    });
    expect(tables(raw)).not.toContain('x');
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

describe.each([
  ['síncrono (escritorio)', false],
  ['asíncrono (Android)', true],
] as const)('%s: contrato de LocalDatabase', (_mode, asyncDriver) => {
  const open = (options: Parameters<typeof openNodeLocalDatabase>[1] = {}) =>
    openNodeLocalDatabase(':memory:', { asyncDriver, ...options });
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
    const { db } = open();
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
    const { db, raw } = open();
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
    const { db } = open();
    for (const sql of ['COMMIT', '/* x */ ROLLBACK', 'SELECT 1; BEGIN']) {
      await expect(db.transaction((tx) => tx.query(sql, []))).rejects.toThrow(
        'adaptador',
      );
    }
  });

  it('una transacción que no termina vence, hace rollback y no congela la cola', async () => {
    const { db, raw } = open({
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

  // En el WebView de Android no hay AsyncLocalStorage: no hay rastreador.
  it.skipIf(asyncDriver)(
    'con rastreador de contexto, una transacción anidada falla de inmediato',
    async () => {
      const { db, raw } = open();
      await expect(
        db.transaction(async (tx) => {
          await insertProbe(tx, 'externa');
          await db.transaction((tx2) => insertProbe(tx2, 'anidada'));
        }),
      ).rejects.toBeInstanceOf(NestedTransactionError);
      expect(probeIds(raw)).toEqual([]);
    },
  );

  it('sin rastreador, una anidada que escribe nunca confirma su parte tras el rollback de la externa', async () => {
    const { db, raw } = open({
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

  it('sin rastreador, una transacción del sync que vence no tumba el cobro encolado detrás de ella', async () => {
    const { db, raw } = open({
      transactionTimeoutMs: 50,
      contextTracker: undefined,
    });
    let sale: Promise<unknown> | undefined;
    // Una página de syncPull que tarda más que el tiempo máximo (Android lento).
    const pull = db.transaction(async (tx) => {
      await insertProbe(tx, 'pagina');
      // El cajero cobra mientras tanto: la venta espera su turno.
      sale = db.transaction((tx2) => insertProbe(tx2, 'venta'));
      await sleep(120);
    }, BACKGROUND_TRANSACTION);
    await expect(pull).rejects.toBeInstanceOf(TransactionTimeoutError);
    await sale;
    expect(probeIds(raw)).toEqual(['venta']);
  });

  it('1. una sentencia que falla deshace la transacción aunque work atrape el error', async () => {
    const { db, raw } = open();
    await db.transaction((tx) => insertProbe(tx, 'existente'));
    await expect(
      db.transaction(async (tx) => {
        await insertProbe(tx, 'nueva');
        try {
          await insertProbe(tx, 'existente'); // llave primaria repetida
        } catch {
          // «Si ya existe, sigo»: no basta, el adaptador ya la registró.
        }
      }),
    ).rejects.toThrow();
    expect(probeIds(raw)).toEqual(['existente']);
  });

  it('regla 2: ventas, líneas y pagos no se pueden modificar ni borrar', async () => {
    const { db } = open();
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
    const { db } = open();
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
  it('una sentencia sin await que falla hace rollback de todo: la venta no queda sin su evento', async () => {
    const { db, raw } = open();
    await expect(
      db.transaction(async (tx) => {
        await insertProbe(tx, 'venta');
        // Sin await (error de programación): igual se espera antes del commit.
        void tx
          .execute('INSERT INTO tabla_que_no_existe VALUES (1)', [])
          .catch(() => undefined);
      }),
    ).rejects.toThrow('tabla_que_no_existe');
    expect(probeIds(raw)).toEqual([]);
  });

  it('una sentencia encadenada sin await tras otra también se revisa antes del commit', async () => {
    const { db, raw } = open();
    await expect(
      db.transaction(async (tx) => {
        await insertProbe(tx, 'venta');
        // `work` termina antes de que la segunda sentencia se pida: el
        // adaptador espera a que la cadena deje de crecer.
        void tx
          .query('SELECT 1', [])
          .then(() =>
            tx.execute('INSERT INTO tabla_que_no_existe VALUES (1)', []),
          )
          .catch(() => undefined);
      }),
    ).rejects.toThrow('tabla_que_no_existe');
    expect(probeIds(raw)).toEqual([]);
  });

  it('las sentencias de un tx corren en el orden en que se piden', async () => {
    const { db, raw } = open();
    await db.transaction(async (tx) => {
      // Las dos sin esperar entre sí: el orden debe ser el pedido.
      const a = insertProbe(tx, 'primera');
      const b = tx.execute(
        "UPDATE fiscal_incident SET reason = 'actualizada' WHERE id = 'primera'",
        [],
      );
      await Promise.all([a, b]);
    });
    expect(raw.prepare('SELECT reason FROM fiscal_incident').all()).toEqual([
      { reason: 'actualizada' },
    ]);
  });
});

describe('adaptador asíncrono: puente lento como en Android', () => {
  it('si vence el tiempo con una sentencia en vuelo, espera que termine y deshace todo', async () => {
    // Cada sentencia tarda 20 ms en el puente y la transacción tiene 150 ms:
    // la primera pide 20 sentencias (400 ms o más), así que vence con una en
    // vuelo aunque el equipo esté cargado. La última transacción, de una
    // sentencia, deja más de 100 ms de margen.
    const { db, raw } = openNodeLocalDatabase(':memory:', {
      asyncDriver: true,
      bridgeDelayMs: 20,
      transactionTimeoutMs: 150,
    });
    const insert = (id: string) => (tx: LocalTransaction) =>
      tx.execute(
        'INSERT INTO fiscal_incident (id, started_at, reason) VALUES (?, ?, ?)',
        [id, '2026-12-01T00:00:00Z', 'prueba'],
      );
    await expect(
      db.transaction(async (tx) => {
        for (let i = 0; i < 20; i++) await insert(`venta-${i}`)(tx);
      }),
    ).rejects.toBeInstanceOf(TransactionTimeoutError);
    // La que estaba en vuelo terminó después del vencimiento y quedó deshecha
    // con todo.
    await sleep(200);
    expect(raw.prepare('SELECT id FROM fiscal_incident').all()).toEqual([]);
    // La cola sigue: una transacción que cabe en el tiempo confirma.
    await db.transaction(insert('siguiente'));
    expect(raw.prepare('SELECT id FROM fiscal_incident').all()).toEqual([
      { id: 'siguiente' },
    ]);
  });
});

describe('adaptador asíncrono: fallas del driver', () => {
  it('si el BEGIN falla, la transacción se rechaza y la siguiente funciona', async () => {
    const raw = new DatabaseSync(':memory:');
    const inner = syncDriverAsAsync(raw as unknown as SqliteDriver);
    let failBegin = true;
    const db = new AsyncSqliteLocalDatabase({
      ...inner,
      begin: async () => {
        if (failBegin) {
          failBegin = false;
          throw new Error('el puente no respondió');
        }
        await inner.begin();
      },
      // El rollback tras un BEGIN fallido no tiene qué deshacer.
      rollback: () => inner.rollback().catch(() => undefined),
    });
    raw.exec('CREATE TABLE t (a INTEGER)');
    const work = vi.fn((tx: LocalTransaction) =>
      tx.execute('INSERT INTO t (a) VALUES (1)', []),
    );
    await expect(db.transaction(work)).rejects.toThrow(
      'el puente no respondió',
    );
    expect(work).not.toHaveBeenCalled();
    await db.transaction(work);
    expect(raw.prepare('SELECT a FROM t').all()).toEqual([{ a: 1 }]);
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
