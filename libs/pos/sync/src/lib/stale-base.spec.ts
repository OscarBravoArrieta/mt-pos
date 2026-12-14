import { openTestDatabase } from '../testing/test-database';
import { lastLocalSeqIn, recordServerProgress, staleSince } from './stale-base';

const TERMINAL = '0193a5c2-8c2f-7d4b-8e3a-5f6b7c8d9e0f';

/** Base con su fila de sync_state y `events` eventos en el outbox. */
function baseWith(events: number) {
  const { db, raw } = openTestDatabase();
  raw
    .prepare('INSERT INTO sync_state (id, terminal_id) VALUES (1, ?)')
    .run(TERMINAL);
  const insert = raw.prepare(
    `INSERT INTO outbox (event_id, event_type, aggregate_type, aggregate_id, payload, protocol_version, occurred_at)
     VALUES (?, 'SaleCompleted', 'Sale', ?, '{}', 1, '2026-12-14T15:00:00Z')`,
  );
  for (let i = 1; i <= events; i++) insert.run(`e${i}`, `s${i}`);
  return { db, raw };
}

const record = (
  db: ReturnType<typeof baseWith>['db'],
  seq: string | null | undefined,
  at = '2026-12-14T15:00:00Z',
) => db.transaction((tx) => recordServerProgress(tx, seq, at));

describe('lastLocalSeqIn', () => {
  it('cuenta lo que se asignó aunque se poden filas del outbox', async () => {
    const { db, raw } = baseWith(5);
    // La poda futura del outbox borraría filas confirmadas.
    raw.exec('DROP TRIGGER IF EXISTS outbox_no_delete');
    raw.prepare('DELETE FROM outbox WHERE local_seq > 2').run();
    await expect(db.transaction((tx) => lastLocalSeqIn(tx))).resolves.toBe(5);
  });

  it('una base sin eventos: 0', async () => {
    const { db } = baseWith(0);
    await expect(db.transaction((tx) => lastLocalSeqIn(tx))).resolves.toBe(0);
  });
});

describe('recordServerProgress', () => {
  it('caja al día o adelante (vendió sin red): no marca nada', async () => {
    const { db } = baseWith(10);
    for (const seq of ['10', '7', '0']) {
      await expect(record(db, seq)).resolves.toBe(false);
    }
    await expect(db.transaction((tx) => staleSince(tx))).resolves.toBeNull();
  });

  it('servidor anterior, nada recibido o valor inválido: no marca nada', async () => {
    const { db } = baseWith(1);
    for (const seq of [undefined, null, '', '-3', '1e9', 'x']) {
      await expect(record(db, seq)).resolves.toBe(false);
    }
    await expect(db.transaction((tx) => staleSince(tx))).resolves.toBeNull();
  });

  it('copia vieja: marca con la hora del servidor y conserva la primera', async () => {
    const { db, raw } = baseWith(3);
    await expect(record(db, '40', '2026-12-14T15:00:00Z')).resolves.toBe(true);
    await record(db, '41', '2026-12-14T15:05:00Z');
    expect(
      raw
        .prepare(
          'SELECT stale_since, stale_local_seq, stale_server_seq FROM sync_state',
        )
        .get(),
    ).toEqual({
      stale_since: '2026-12-14T15:00:00Z',
      stale_local_seq: 3,
      stale_server_seq: '41',
    });
  });

  it('la marca nunca se borra sola, aunque después la caja quede adelante', async () => {
    const { db } = baseWith(3);
    await record(db, '40');
    await record(db, '2');
    await expect(db.transaction((tx) => staleSince(tx))).resolves.toBe(
      '2026-12-14T15:00:00Z',
    );
  });

  it('compara como BigInt: un localSeq del servidor más allá de 2^53', async () => {
    const { db } = baseWith(1);
    await expect(record(db, '9007199254740993')).resolves.toBe(true);
  });
});
