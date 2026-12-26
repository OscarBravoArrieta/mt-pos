// La reapertura real de Android (`reopenMobileDatabase`) contra un plugin
// falso que se comporta como `@capacitor-community/sqlite` en lo que importa
// aquí: identifica la conexión por su nombre, no por el objeto, y atiende las
// llamadas una por una, en orden, en su hilo.
import { DatabaseSync } from 'node:sqlite';
import {
  AsyncSqliteLocalDatabase,
  runLocalMigrationsAsync,
} from '@mt-pos/pos-local-db';
import { loadLocalMigrations } from '@mt-pos/pos-local-db/testing';
import { appendToOutbox, type SqlValue } from '@mt-pos/pos-sync';
import { newId } from '@mt-pos/shared-domain';
import { capacitorSqliteDriver } from './capacitor-sqlite-driver';
import {
  connectMobileDatabase,
  reopenMobileDatabase,
  type MobileSqliteConnection,
  type MobileSqlitePlugin,
} from './mobile-connection';

function fakePlugin(native: DatabaseSync) {
  /** Llamadas en el orden en que las atendió el hilo del plugin. */
  const log: string[] = [];
  /** Llamadas que esperan una señal antes de terminar (una vez cada una). */
  const holds = new Map<string, Promise<void>>();
  let thread: Promise<unknown> = Promise.resolve();
  /** La conexión registrada con el nombre «caja». */
  let registered: { opened: boolean } | null = null;

  const onThread = <T>(op: string, work: () => T): Promise<T> => {
    const run = async () => {
      log.push(op);
      const hold = holds.get(op);
      if (hold) {
        holds.delete(op);
        await hold;
      }
      return work();
    };
    const result = thread.then(run, run);
    thread = result.catch(() => undefined);
    return result;
  };
  const opened = () => {
    if (!registered?.opened) throw new Error('No available connection for caja');
  };
  // Cualquier objeto opera sobre la conexión registrada con el nombre.
  const connection = (): MobileSqliteConnection => ({
    open: () =>
      onThread('open', () => {
        if (!registered) throw new Error('No available connection for caja');
        registered.opened = true;
      }),
    query: (statement: string, values: SqlValue[] = []) =>
      onThread('query', () => {
        opened();
        return { values: native.prepare(statement).all(...values) };
      }),
    beginTransaction: () =>
      onThread('begin', () => {
        opened();
        native.exec('BEGIN EXCLUSIVE');
      }),
    commitTransaction: () =>
      onThread('commit', () => {
        opened();
        native.exec('COMMIT');
      }),
    rollbackTransaction: () =>
      onThread('rollback', () => {
        opened();
        native.exec('ROLLBACK');
      }),
    isTransactionActive: () =>
      onThread('active', () => {
        opened();
        return { result: native.isTransaction };
      }),
  });
  const plugin: MobileSqlitePlugin = {
    createConnection: () =>
      onThread('create', () => {
        if (registered) throw new Error('Connection caja already exists');
        registered = { opened: false };
        return connection();
      }),
    closeConnection: () =>
      onThread('close', () => {
        if (!registered) throw new Error('No available connection for caja');
        // Al cerrar, SQLite deshace lo que no se confirmó.
        if (native.isTransaction) native.exec('ROLLBACK');
        registered = null;
      }),
  };
  return {
    plugin,
    log,
    /** La próxima llamada `op` espera hasta llamar a la función devuelta. */
    hold(op: string): () => void {
      let release!: () => void;
      holds.set(op, new Promise<void>((r) => (release = r)));
      return () => release();
    },
    isOpen: () => registered?.opened === true,
    /** Espera a que el hilo del plugin quede libre. */
    idle: async () => {
      let seen: Promise<unknown>;
      do {
        seen = thread;
        await seen;
        await new Promise((r) => setTimeout(r, 0));
      } while (seen !== thread);
    },
  };
}

describe('reopenMobileDatabase con el plugin por nombre', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  /** Base abierta y un driver con reapertura de 50 ms. */
  async function setup() {
    const native = new DatabaseSync(':memory:');
    const fake = fakePlugin(native);
    const driver = capacitorSqliteDriver(
      await connectMobileDatabase(fake.plugin),
      {
        reopenTimeoutMs: 50,
        reopen: (reason, signal) =>
          reopenMobileDatabase(fake.plugin, reason, signal),
      },
    );
    const db = new AsyncSqliteLocalDatabase(driver);
    // Transacción que quedó abierta en SQLite: el BEGIN falla y se reabre.
    native.exec('BEGIN');
    fake.log.length = 0;
    return { native, fake, db };
  }
  const selectOne = (db: AsyncSqliteLocalDatabase) =>
    db.transaction((tx) => tx.query('SELECT 1 AS n', []));

  it('una reapertura vencida no sigue cuando el plugin responde', async () => {
    const { fake, db } = await setup();
    const release = fake.hold('close');
    await expect(selectOne(db)).rejects.toThrow(/no se reabrió en 50 ms/);
    release();
    await fake.idle();
    // Terminó la llamada que estaba en vuelo y no hizo nada más.
    expect(fake.log).toEqual(['begin', 'close']);
    expect(fake.isOpen()).toBe(false);
    await expect(selectOne(db)).resolves.toEqual([{ n: 1 }]);
  });

  it('una reapertura vencida no cierra ni toca la conexión de la siguiente', async () => {
    const { native, fake, db } = await setup();
    const release = fake.hold('close');
    await expect(selectOne(db)).rejects.toThrow(/no se reabrió en 50 ms/);
    // El plugin vuelve a responder mientras corre la reapertura siguiente.
    setTimeout(release, 10);
    await expect(selectOne(db)).resolves.toEqual([{ n: 1 }]);
    await fake.idle();
    expect(fake.log).toEqual([
      'begin', // falla: la transacción sigue abierta en SQLite
      'close', // reapertura 1, vence esperando
      'close', // reapertura 2: ya no hay conexión (la cerró la 1)
      'create',
      'open',
      'query', // llave verificada
      'query', // PRAGMA
      'begin',
      'query',
      'commit',
    ]);
    expect(fake.isOpen()).toBe(true);
    expect(native.isTransaction).toBe(false);
    await expect(selectOne(db)).resolves.toEqual([{ n: 1 }]);
  });

  it('un BEGIN que vence y termina tarde deja la transacción abierta: el cierre de la reapertura la deshace y la venta pasa con su outbox', async () => {
    const native = new DatabaseSync(':memory:');
    const fake = fakePlugin(native);
    const driver = capacitorSqliteDriver(
      await connectMobileDatabase(fake.plugin),
      {
        callTimeoutMs: 50,
        reopenTimeoutMs: 1_000,
        reopen: (reason, signal) =>
          reopenMobileDatabase(fake.plugin, reason, signal),
      },
    );
    await runLocalMigrationsAsync(driver, loadLocalMigrations());
    const db = new AsyncSqliteLocalDatabase(driver);
    const terminalId = newId();
    const sale = () =>
      db.transaction((tx) =>
        appendToOutbox(
          tx,
          { terminalId, now: () => new Date('2026-12-23T15:00:00Z') },
          {
            eventType: 'SaleCompleted',
            aggregateType: 'Sale',
            aggregateId: newId(),
            payload: { ok: true },
          },
        ),
      );
    const release = fake.hold('begin');
    fake.log.length = 0;
    await expect(sale()).rejects.toThrow(/no respondió a beginTransaction/);
    // El BEGIN termina tarde en el lado nativo: la transacción queda abierta.
    release();
    await fake.idle();
    expect(native.isTransaction).toBe(true);

    await sale();
    await fake.idle();
    expect(fake.log.slice(0, 7)).toEqual([
      'begin', // vence; termina tarde
      'close', // reapertura en el BEGIN siguiente: deshace la abierta
      'create',
      'open',
      'query',
      'query',
      'begin',
    ]);
    expect(native.isTransaction).toBe(false);
    expect(
      native.prepare('SELECT local_seq FROM outbox').all(),
    ).toEqual([{ local_seq: 1 }]);
  });
});
