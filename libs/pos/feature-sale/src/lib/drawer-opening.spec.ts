// Registro de aperturas del cajón contra SQLite real con las migraciones.
import { openNodeLocalDatabase } from '@mt-pos/pos-local-db/testing';
import { readOutboxEvent } from '@mt-pos/pos-sync';
import { isUuidV7 } from '@mt-pos/shared-domain';
import { DrawerOpeningError, recordDrawerOpening } from './drawer-opening';

const TERMINAL = '0193a3e0-0000-7000-8000-000000000001';
const ANA = '0193a3e0-0000-7000-8000-00000000d101';
const NOW = new Date('2026-12-28T15:00:00.000Z');

function setup(enrolled = true) {
  const { db, raw } = openNodeLocalDatabase();
  if (enrolled) {
    raw
      .prepare('INSERT INTO terminal_config VALUES (1, ?, ?, ?)')
      .run(TERMINAL, TERMINAL, TERMINAL);
  }
  const rows = (table: string) => raw.prepare(`SELECT * FROM ${table}`).all();
  const record = (patch: object = {}) =>
    recordDrawerOpening(
      db,
      { now: () => NOW },
      { userId: ANA, printerId: 'caja', reason: 'GIVE_CHANGE', ...patch },
    );
  return { raw, rows, record };
}

describe('recordDrawerOpening', () => {
  it('guarda la apertura y su evento juntos', async () => {
    const t = setup();
    const { openingId } = await t.record({
      reason: 'OTHER',
      note: ' Moneda atascada ',
    });
    expect(isUuidV7(openingId)).toBe(true);
    expect(t.rows('drawer_opening')).toEqual([
      {
        id: openingId,
        user_id: ANA,
        printer_id: 'caja',
        reason: 'OTHER',
        note: 'Moneda atascada',
        occurred_at: NOW.toISOString(),
        shift_id: null,
      },
    ]);
    const [row] = t.rows('outbox') as { local_seq: number; payload: string }[];
    expect(readOutboxEvent(row)).toMatchObject({
      terminalId: TERMINAL,
      localSeq: 1,
      eventType: 'DrawerOpened',
      aggregateType: 'CashMovement',
      aggregateId: openingId,
      occurredAt: NOW.toISOString(),
      payload: {
        openingId,
        userId: ANA,
        shiftId: null,
        reason: 'OTHER',
        note: 'Moneda atascada',
      },
    });
  });

  it('si el evento no se puede escribir, tampoco queda la apertura', async () => {
    const t = setup();
    t.raw.exec(
      `CREATE TRIGGER rompe BEFORE INSERT ON outbox
       BEGIN SELECT RAISE(ABORT, 'disco lleno'); END`,
    );
    await expect(t.record()).rejects.toThrow('disco lleno');
    expect(t.rows('drawer_opening')).toEqual([]);
  });

  it.each([
    ['sin motivo escrito', { reason: 'OTHER' }],
    ['motivo desconocido', { reason: 'X' }],
    ['nota larga', { note: 'x'.repeat(201) }],
    ['usuario que no es UUID', { userId: 'ana' }],
  ])('%s: no escribe nada', async (_name, patch) => {
    const t = setup();
    await expect(t.record(patch)).rejects.toBeInstanceOf(DrawerOpeningError);
    expect(t.rows('drawer_opening')).toEqual([]);
    expect(t.rows('outbox')).toEqual([]);
  });

  it('una caja sin enrolar no registra, así que no abre', async () => {
    const t = setup(false);
    await expect(t.record()).rejects.toThrow('enrolada');
    expect(t.rows('drawer_opening')).toEqual([]);
  });
});
