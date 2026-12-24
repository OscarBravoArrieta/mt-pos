import { openTestDatabase } from '../testing/test-database';
import {
  applyStaleClearance,
  lastLocalSeqIn,
  markStaleBase,
  recordServerProgress,
  staleSince,
} from './stale-base';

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

describe('applyStaleClearance', () => {
  const MARKED = '2026-12-14T15:00:00Z';
  const AFTER = '2026-12-14T16:00:00.000Z';

  /** Base de 10 eventos, marcada por LOCAL_SEQ_REUSED en el evento 4. */
  function marked() {
    const base = baseWith(10);
    base.raw
      .prepare(
        `UPDATE sync_state SET stale_since = ?, stale_local_seq = 10, stale_server_seq = '12' WHERE id = 1`,
      )
      .run(MARKED);
    base.raw
      .prepare(
        `UPDATE outbox SET needs_review = 1, last_error = 'CONFLICT: LOCAL_SEQ_REUSED' WHERE local_seq = 4`,
      )
      .run();
    // Otra fila en revisión por otra causa: no se toca.
    base.raw
      .prepare(
        `UPDATE outbox SET needs_review = 1, last_error = 'CONFLICT: DUPLICATE_UNIQUE_VALUE' WHERE local_seq = 5`,
      )
      .run();
    return base;
  }

  const clear = (
    db: ReturnType<typeof baseWith>['db'],
    seq: string | null | undefined,
    cleared: string | null | undefined,
  ) => db.transaction((tx) => applyStaleClearance(tx, seq, cleared));

  const review = (raw: ReturnType<typeof baseWith>['raw']) =>
    raw
      .prepare('SELECT local_seq FROM outbox WHERE needs_review = 1 ORDER BY local_seq')
      .all();

  it('desbloqueo posterior a la marca y base al día: reencola los LOCAL_SEQ_REUSED y borra la marca cuando el servidor respondió por ellos', async () => {
    const { db, raw } = marked();
    // Primera fase: reencola, pero la marca sigue hasta que el servidor
    // responda por la fila (la caja no vende entretanto).
    await expect(clear(db, '10', AFTER)).resolves.toBe(false);
    expect(review(raw)).toEqual([{ local_seq: 5 }]);
    await expect(db.transaction((tx) => staleSince(tx))).resolves.toBe(MARKED);
    // El servidor respondió lo guardado: era el mismo evento.
    raw
      .prepare(
        `UPDATE outbox SET status = 'APPLIED', last_error = NULL WHERE local_seq = 4`,
      )
      .run();
    await expect(clear(db, '10', AFTER)).resolves.toBe(true);
    expect(
      raw
        .prepare(
          'SELECT stale_since, stale_local_seq, stale_server_seq FROM sync_state',
        )
        .get(),
    ).toEqual({
      stale_since: null,
      stale_local_seq: null,
      stale_server_seq: null,
    });
    expect(
      raw.prepare('SELECT stale_last_at FROM sync_state').get(),
    ).toEqual({ stale_last_at: null });
    // Ya sin marca: no hace nada más.
    await expect(clear(db, '10', AFTER)).resolves.toBe(false);
  });

  it('se compara con la última detección: una posterior al desbloqueo no se borra aunque la primera sea anterior', async () => {
    const { db, raw } = marked();
    // Otra detección, después del desbloqueo.
    await db.transaction((tx) =>
      markStaleBase(tx, '2026-12-14T17:00:00Z', 10, null),
    );
    await expect(clear(db, '10', AFTER)).resolves.toBe(false);
    expect(review(raw)).toEqual([{ local_seq: 4 }, { local_seq: 5 }]);
    expect(
      raw.prepare('SELECT stale_since, stale_last_at FROM sync_state').get(),
    ).toEqual({ stale_since: MARKED, stale_last_at: '2026-12-14T17:00:00Z' });
  });

  it('una marca posterior al desbloqueo no se borra', async () => {
    const { db, raw } = marked();
    await expect(clear(db, '10', '2026-12-14T14:59:59Z')).resolves.toBe(false);
    await expect(clear(db, '10', MARKED)).resolves.toBe(false);
    await expect(db.transaction((tx) => staleSince(tx))).resolves.toBe(MARKED);
    expect(review(raw)).toEqual([{ local_seq: 4 }, { local_seq: 5 }]);
  });

  it('si la base sigue atrás o no se sabe, no se borra', async () => {
    const { db } = marked();
    for (const seq of ['11', null, undefined, 'x']) {
      await expect(clear(db, seq, AFTER)).resolves.toBe(false);
    }
    await expect(db.transaction((tx) => staleSince(tx))).resolves.toBe(MARKED);
  });

  it('sin desbloqueo, servidor anterior o valor inválido: no hace nada', async () => {
    const { db } = marked();
    for (const cleared of [null, undefined, '', 'ayer']) {
      await expect(clear(db, '10', cleared)).resolves.toBe(false);
    }
    await expect(db.transaction((tx) => staleSince(tx))).resolves.toBe(MARKED);
  });

  it('una base sin marca no cambia nada', async () => {
    const { db, raw } = baseWith(3);
    raw
      .prepare(
        `UPDATE outbox SET needs_review = 1, last_error = 'CONFLICT: LOCAL_SEQ_REUSED' WHERE local_seq = 2`,
      )
      .run();
    await expect(clear(db, '3', AFTER)).resolves.toBe(false);
    expect(review(raw)).toEqual([{ local_seq: 2 }]);
  });
});
