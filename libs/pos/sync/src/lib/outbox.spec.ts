// Prueba el outbox y el contrato de LocalDatabase contra SQLite real
// (`node:sqlite`, Node 26) con el esquema de
// libs/pos/local-db/migrations/local-sync.sql. La librería es agnóstica; solo
// esta prueba usa módulos de Node. Los adaptadores reales (better-sqlite3,
// Capacitor) deben pasar las pruebas del bloque «contrato de LocalDatabase».
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isUuidV7 } from '@mt-pos/shared-domain';
import {
  TRANSACTION_CONTROL,
  type LocalDatabase,
  type LocalTransaction,
  type SqlRow,
  type SqlValue,
} from './local-database';
import { appendToOutbox, readOutboxEvent, type OutboxContext } from './outbox';

const SCHEMA = readFileSync(
  join(import.meta.dirname, '../../../local-db/migrations/local-sync.sql'),
  'utf8',
);

/**
 * Adaptador de referencia de `LocalDatabase` sobre `node:sqlite`. Cumple el
 * contrato de local-database.ts: tx nuevo por transacción y cerrado al
 * terminar, transacciones en serie y control de transacción solo del adaptador.
 */
function openTestDatabase(): { db: LocalDatabase; raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');
  raw.exec(SCHEMA);
  raw.exec('CREATE TABLE sale_probe (id TEXT PRIMARY KEY)');
  let queue: Promise<unknown> = Promise.resolve();

  const db: LocalDatabase = {
    transaction(work) {
      const run = async () => {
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
        const tx: LocalTransaction = {
          async execute(sql: string, params: readonly SqlValue[]) {
            guard(sql);
            raw.prepare(sql).run(...params);
          },
          async query<T extends SqlRow = SqlRow>(
            sql: string,
            params: readonly SqlValue[],
          ) {
            guard(sql);
            return raw.prepare(sql).all(...params) as unknown as T[];
          },
        };
        raw.exec('BEGIN');
        try {
          const result = await work(tx);
          raw.exec('COMMIT');
          return result;
        } catch (error) {
          raw.exec('ROLLBACK');
          throw error;
        } finally {
          open = false;
        }
      };
      // Cola: una transacción espera a que termine la anterior.
      const result = queue.then(run, run);
      queue = result.catch(() => undefined);
      return result;
    },
  };
  return { db, raw };
}

const ctx: OutboxContext = {
  terminalId: '0193a3e0-0000-7000-8000-000000000001',
  now: () => new Date('2026-11-30T15:04:05.000Z'),
};

const saleCompleted = {
  eventType: 'SaleCompleted',
  aggregateType: 'Sale',
  aggregateId: '0193a3e0-0000-7000-8000-0000000000aa',
  payload: { total: '2380.00', lines: 1 },
} as const;

interface OutboxDbRow {
  local_seq: number;
  event_id: string;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  payload: string;
  protocol_version: number;
  occurred_at: string;
  status: string;
}

function outboxRows(raw: DatabaseSync): OutboxDbRow[] {
  return raw
    .prepare('SELECT * FROM outbox ORDER BY local_seq')
    .all() as unknown as OutboxDbRow[];
}

function probeIds(raw: DatabaseSync): string[] {
  return (
    raw.prepare('SELECT id FROM sale_probe ORDER BY id').all() as unknown as {
      id: string;
    }[]
  ).map((r) => r.id);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('appendToOutbox', () => {
  it('escribe el evento en la tabla outbox real, pendiente y con el sobre completo', async () => {
    const { db, raw } = openTestDatabase();
    const draft = await db.transaction((tx) =>
      appendToOutbox(tx, ctx, saleCompleted),
    );

    expect(isUuidV7(draft.eventId)).toBe(true);
    expect(draft).toMatchObject({
      terminalId: ctx.terminalId,
      protocolVersion: 1,
      occurredAt: '2026-11-30T15:04:05.000Z',
    });
    const [row] = outboxRows(raw);
    expect(row).toMatchObject({
      local_seq: 1,
      event_id: draft.eventId,
      event_type: 'SaleCompleted',
      aggregate_type: 'Sale',
      aggregate_id: saleCompleted.aggregateId,
      protocol_version: 1,
      occurred_at: '2026-11-30T15:04:05.000Z',
      status: 'PENDING',
    });
    expect(JSON.parse(row.payload)).toEqual(draft);
  });

  it('regla 4: si la transacción falla, ni el cambio ni el evento quedan guardados', async () => {
    const { db, raw } = openTestDatabase();
    await expect(
      db.transaction(async (tx) => {
        await tx.execute('INSERT INTO sale_probe (id) VALUES (?)', ['venta-1']);
        await appendToOutbox(tx, ctx, saleCompleted);
        throw new Error('falla una validación antes del commit');
      }),
    ).rejects.toThrow('falla una validación');

    expect(outboxRows(raw)).toEqual([]);
    expect(probeIds(raw)).toEqual([]);
  });

  it('local_seq crece en el orden de escritura y cada evento tiene su propio id', async () => {
    const { db, raw } = openTestDatabase();
    const ids = await db.transaction(async (tx) => [
      (await appendToOutbox(tx, ctx, saleCompleted)).eventId,
      (await appendToOutbox(tx, ctx, saleCompleted)).eventId,
      (await appendToOutbox(tx, ctx, saleCompleted)).eventId,
    ]);
    const rows = outboxRows(raw);
    expect(rows.map((r) => r.local_seq)).toEqual([1, 2, 3]);
    expect(rows.map((r) => r.event_id)).toEqual(ids);
    expect(new Set(ids).size).toBe(3);
  });

  it('rechaza un evento sin tipo, agregado o id de agregado', async () => {
    const { db } = openTestDatabase();
    await expect(
      db.transaction((tx) =>
        appendToOutbox(tx, ctx, { ...saleCompleted, eventType: ' ' }),
      ),
    ).rejects.toThrow('eventType');
    await expect(
      db.transaction((tx) =>
        appendToOutbox(tx, ctx, { ...saleCompleted, aggregateId: '' }),
      ),
    ).rejects.toThrow('aggregateId');
  });

  it('rechaza ids que el backend no podría guardar: terminal sin enrolar o agregado que no es UUID', async () => {
    const { db, raw } = openTestDatabase();
    await expect(
      db.transaction((tx) =>
        appendToOutbox(tx, { ...ctx, terminalId: 'caja-1' }, saleCompleted),
      ),
    ).rejects.toThrow('terminalId');
    await expect(
      db.transaction((tx) =>
        appendToOutbox(tx, ctx, { ...saleCompleted, aggregateId: 'venta-1' }),
      ),
    ).rejects.toThrow('aggregateId');
    expect(outboxRows(raw)).toEqual([]);
  });

  it('acepta un agregado que nació fuera de la caja (UUID de otra versión)', async () => {
    const { db, raw } = openTestDatabase();
    await db.transaction((tx) =>
      appendToOutbox(tx, ctx, {
        eventType: 'CustomerUpdated',
        aggregateType: 'Customer',
        aggregateId: '0193a3e0-7c2a-4f1b-9c3d-123456789abc', // v4, importado
        payload: { phone: '3001234567' },
      }),
    );
    expect(outboxRows(raw)).toHaveLength(1);
  });

  it('rechaza una hora del dispositivo inválida', async () => {
    const { db } = openTestDatabase();
    await expect(
      db.transaction((tx) =>
        appendToOutbox(tx, { ...ctx, now: () => new Date('x') }, saleCompleted),
      ),
    ).rejects.toThrow('hora del dispositivo');
  });
});

describe('readOutboxEvent', () => {
  it('arma el SyncEvent a enviar: el sobre guardado más localSeq', async () => {
    const { db, raw } = openTestDatabase();
    const draft = await db.transaction((tx) =>
      appendToOutbox(tx, ctx, saleCompleted),
    );
    const [row] = outboxRows(raw);
    expect(readOutboxEvent(row)).toEqual({ ...draft, localSeq: 1 });
  });

  it('rechaza una fila sin local_seq válido', () => {
    expect(() => readOutboxEvent({ local_seq: 0, payload: '{}' })).toThrow(
      'local_seq',
    );
  });
});

describe('contrato de LocalDatabase (todo adaptador debe cumplirlo)', () => {
  it('1. un tx guardado no sirve después del commit ni del rollback', async () => {
    const { db, raw } = openTestDatabase();
    let afterCommit: LocalTransaction | undefined;
    await db.transaction(async (tx) => {
      afterCommit = tx;
    });
    await expect(
      appendToOutbox(afterCommit as LocalTransaction, ctx, saleCompleted),
    ).rejects.toThrow('cerrada');

    let afterRollback: LocalTransaction | undefined;
    await expect(
      db.transaction(async (tx) => {
        afterRollback = tx;
        throw new Error('falla');
      }),
    ).rejects.toThrow('falla');
    await expect(
      (afterRollback as LocalTransaction).query('SELECT 1', []),
    ).rejects.toThrow('cerrada');
    expect(outboxRows(raw)).toEqual([]);
  });

  it('2. dos transacciones a la vez se ejecutan en serie, sin mezclarse', async () => {
    const { db, raw } = openTestDatabase();
    const order: string[] = [];
    const a = db.transaction(async (tx) => {
      order.push('A:inicio');
      await tx.execute('INSERT INTO sale_probe (id) VALUES (?)', ['a']);
      await sleep(20);
      order.push('A:fin');
      throw new Error('A falla');
    });
    const b = db.transaction(async (tx) => {
      order.push('B:inicio');
      await tx.execute('INSERT INTO sale_probe (id) VALUES (?)', ['b']);
      order.push('B:fin');
    });
    await expect(a).rejects.toThrow('A falla');
    await b;
    expect(order).toEqual(['A:inicio', 'A:fin', 'B:inicio', 'B:fin']);
    // El rollback de A no se lleva lo de B.
    expect(probeIds(raw)).toEqual(['b']);
  });

  it('3. el código de negocio no puede abrir ni cerrar transacciones', async () => {
    const { db } = openTestDatabase();
    const forbidden = [
      'COMMIT',
      'begin',
      '  ROLLBACK',
      'SAVEPOINT x',
      '/* nota */ COMMIT',
      '-- nota\nCOMMIT',
      'INSERT INTO sale_probe (id) VALUES (1); COMMIT',
    ];
    for (const sql of forbidden) {
      await expect(db.transaction((tx) => tx.execute(sql, []))).rejects.toThrow(
        'adaptador',
      );
    }
    await expect(
      db.transaction((tx) => tx.query('COMMIT', [])),
    ).rejects.toThrow('adaptador');
    // Un END dentro de un CASE no es control de transacción.
    await expect(
      db.transaction((tx) =>
        tx.query("SELECT CASE WHEN 1 THEN 'a' END AS x", []),
      ),
    ).resolves.toEqual([{ x: 'a' }]);
  });

  it('regla 6: el consecutivo DIAN se toma dentro de la misma transacción', async () => {
    const { db, raw } = openTestDatabase();
    raw
      .prepare(
        `INSERT INTO numbering_cursor
          (numbering_range_id, document_type, prefix, range_to, next_number, valid_to)
          VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run('rango-1', 'POS', 'CJ1', 2, 1, '2027-12-31');
    raw
      .prepare(
        `INSERT INTO numbering_cursor
          (numbering_range_id, document_type, prefix, range_to, next_number, valid_to)
          VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run('rango-2', 'POS', 'CJ2', 5000, 1, '2027-12-31');

    // El rango se elige por tipo de documento y fecha local (AAAA-MM-DD),
    // no por un id fijo: al agotarse uno, sigue el siguiente vigente.
    const takeNumber = (localDate: string) =>
      db.transaction(async (tx) => {
        const [row] = await tx.query<{ number: number; prefix: string }>(
          `UPDATE numbering_cursor SET next_number = next_number + 1
            WHERE numbering_range_id = (
              SELECT numbering_range_id FROM numbering_cursor
               WHERE document_type = ? AND next_number <= range_to AND valid_to >= ?
               ORDER BY prefix LIMIT 1)
            RETURNING next_number - 1 AS number, prefix`,
          ['POS', localDate],
        );
        return `${row.prefix}${row.number}`;
      });

    const numbers = await Promise.all(
      [1, 2, 3].map(() => takeNumber('2026-11-30')),
    );
    expect(numbers).toEqual(['CJ11', 'CJ12', 'CJ21']);
  });
});
