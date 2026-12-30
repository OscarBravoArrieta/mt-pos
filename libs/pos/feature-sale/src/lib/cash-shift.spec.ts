// Turnos de caja contra SQLite real con las migraciones, sin red.
import {
  openNodeLocalDatabase,
  seedPosUser,
} from '@mt-pos/pos-local-db/testing';
import { readOutboxEvent } from '@mt-pos/pos-sync';
import { hashPin, SYSTEM_ROLES } from '@mt-pos/shared-authz';
import { newId } from '@mt-pos/shared-domain';
import {
  closeShift,
  createShiftDesk,
  openShift,
  shiftState,
} from './cash-shift';
import { completeSale } from './complete-sale';
import { recordDrawerOpening } from './drawer-opening';
import { registerProblem } from './register-problem';
import type { CashMovementRequest } from './shift-bridge';
import { ShiftError } from './shift-error';

const id = (n: number) => `0193a3e0-0000-7000-8000-00000000e${n}`;
const TERMINAL = id(101);
const ANA = id(201);
const BETO = id(202);
const SARA = id(203);
const WATER = id(301);
const CASH = id(401);
const CARD = id(402);
const OLD = id(403);
const PIN = '482915';
const NOW = new Date('2026-12-29T15:00:00.000Z');
const clock = { now: () => NOW };

let pinHash = '';
beforeAll(async () => {
  pinHash = await hashPin(PIN);
});

function setup(options: { shifts?: boolean; users?: boolean } = {}) {
  const { db, raw } = openNodeLocalDatabase();
  const run = (sql: string, ...params: (string | number | null)[]) =>
    raw.prepare(sql).run(...params);
  run(
    'INSERT INTO terminal_config VALUES (1, ?, ?, ?)',
    TERMINAL,
    id(111),
    id(112),
  );
  run(
    `INSERT INTO sync_state (id, terminal_id, online, clock_skew_ms, initial_pull_at, cash_shifts_since)
     VALUES (1, ?, 1, 0, ?, ?)`,
    TERMINAL,
    NOW.toISOString(),
    options.shifts === false ? null : NOW.toISOString(),
  );
  run(
    "INSERT INTO catalog_variant (id, sku, name, price) VALUES (?, 'AGUA', 'Agua', '2000.10')",
    WATER,
  );
  const method = (key: string, code: string, active = 1) =>
    run(
      'INSERT INTO payment_method (id, code, name, type, allows_change, active) VALUES (?, ?, ?, ?, ?, ?)',
      key,
      code,
      `Medio ${code}`,
      code === 'CASH' ? 'CASH' : 'CARD',
      code === 'CASH' ? 1 : 0,
      active,
    );
  method(CASH, 'CASH');
  method(CARD, 'CARD');
  method(OLD, 'OLD', 0);
  run(
    `INSERT INTO numbering_cursor (numbering_range_id, document_type, prefix, range_to, next_number, valid_to)
     VALUES (?, 'POS_EQUIVALENT', 'CJ', 5000, 1, '2027-12-31')`,
    id(501),
  );
  if (options.users !== false) {
    for (const [user, name, role] of [
      [ANA, 'Ana', 'cajero'],
      [BETO, 'Beto', 'cajero'],
      [SARA, 'Sara', 'supervisor'],
    ] as const) {
      seedPosUser(raw, { id: user, name, rules: SYSTEM_ROLES[role], pinHash });
    }
  }
  const sell = (cashierId: string, method = CASH, tendered?: string) =>
    completeSale(
      db,
      { terminalId: TERMINAL, now: clock.now },
      {
        saleId: newId(),
        cashierId,
        lines: [{ variantId: WATER, quantity: '1' }],
        payment: { paymentMethodId: method, tendered },
      },
    );
  const rows = <T = Record<string, unknown>>(sql: string) =>
    raw.prepare(sql).all() as T[];
  const events = () =>
    rows<{ local_seq: number; payload: string }>(
      'SELECT local_seq, payload FROM outbox ORDER BY local_seq',
    ).map(readOutboxEvent);
  const desk = createShiftDesk(db, clock);
  return { db, raw, run, sell, rows, events, desk };
}

const count = (paymentMethodId: string, counted: string) => ({
  paymentMethodId,
  counted,
});

describe('turnos de caja', () => {
  it('abre, vende y cierra: lo esperado es la base más lo vendido, sin el vuelto', async () => {
    const t = setup();
    const { shiftId } = await openShift(t.db, clock, {
      userId: ANA,
      openingCash: '100000',
    });
    await t.sell(ANA, CASH, '5000');
    await t.sell(ANA, CASH);
    await t.sell(ANA, CARD);
    const closed = await closeShift(t.db, clock, {
      shiftId,
      userId: ANA,
      counts: [
        {
          ...count(CASH, '104000'),
          denominations: { '50000': 2, '2000': 2 },
        },
        count(CARD, '2000.10'),
      ],
      notes: ' Faltó sencillo ',
    });
    expect(closed.lines).toEqual([
      {
        paymentMethodId: CASH,
        name: 'Medio CASH',
        expected: '104000.20',
        counted: '104000.00',
        difference: '-0.20',
      },
      {
        paymentMethodId: CARD,
        name: 'Medio CARD',
        expected: '2000.10',
        counted: '2000.10',
        difference: '0.00',
      },
    ]);
    const events = t.events();
    expect(events.map((e) => e.eventType)).toEqual([
      'ShiftOpened',
      'SaleCompleted',
      'SaleCompleted',
      'SaleCompleted',
      'ShiftClosed',
    ]);
    expect(events[0]).toMatchObject({
      aggregateType: 'CashShift',
      aggregateId: shiftId,
      payload: { shiftId, openedBy: ANA, openingCash: '100000.00' },
    });
    expect(events[1]?.payload).toMatchObject({ shiftId });
    expect(events[4]).toMatchObject({
      aggregateId: shiftId,
      payload: {
        shiftId,
        closedBy: ANA,
        notes: 'Faltó sencillo',
        counts: [
          {
            paymentMethodId: CASH,
            difference: '-0.20',
            denominations: { '50000': 2, '2000': 2 },
          },
          { paymentMethodId: CARD, denominations: null },
        ],
      },
    });
    expect(t.rows('SELECT DISTINCT shift_id FROM sale')).toEqual([
      { shift_id: shiftId },
    ]);
    expect((await shiftState(t.db)).shift).toBeNull();
  });

  it('las ventas de un turno anterior no cuentan en el siguiente', async () => {
    const t = setup();
    const first = await openShift(t.db, clock, {
      userId: ANA,
      openingCash: '0',
    });
    await t.sell(ANA);
    const counts = [count(CASH, '0'), count(CARD, '0')];
    await closeShift(t.db, clock, { ...first, userId: ANA, counts });
    const second = await openShift(t.db, clock, {
      userId: BETO,
      openingCash: '500',
    });
    const closed = await closeShift(t.db, clock, {
      ...second,
      userId: BETO,
      counts,
    });
    expect(closed.lines[0]?.expected).toBe('500.00');
  });

  it('un solo turno abierto, también en la base', async () => {
    const t = setup();
    await openShift(t.db, clock, { userId: ANA, openingCash: '0' });
    await expect(
      openShift(t.db, clock, { userId: BETO, openingCash: '0' }),
    ).rejects.toMatchObject({ code: 'ALREADY_OPEN' });
    expect(() =>
      t.run(
        "INSERT INTO cash_shift (id, opened_by, opened_at, opening_cash) VALUES ('x', 'y', 'z', '0')",
      ),
    ).toThrow('UNIQUE');
    expect(t.events()).toHaveLength(1);
  });

  it('un turno solo se cierra una vez y no se edita ni se borra (regla 2)', async () => {
    const t = setup();
    const shift = await openShift(t.db, clock, {
      userId: ANA,
      openingCash: '0',
    });
    expect(() => t.run("UPDATE cash_shift SET opening_cash = '9'")).toThrow(
      'regla 2',
    );
    expect(() =>
      t.run("UPDATE cash_shift SET opening_cash = '9', closed_at = 'x'"),
    ).toThrow('regla 2');
    const close = () =>
      closeShift(t.db, clock, {
        ...shift,
        userId: ANA,
        counts: [count(CASH, '0'), count(CARD, '0')],
      });
    await close();
    await expect(close()).rejects.toMatchObject({ code: 'NOT_OPEN' });
    expect(() => t.run('UPDATE cash_shift SET closed_at = NULL')).toThrow(
      'regla 2',
    );
    expect(() => t.run('DELETE FROM cash_shift')).toThrow('regla 2');
    expect(() => t.run("UPDATE cash_shift_count SET counted = '1'")).toThrow(
      'regla 2',
    );
    expect(() => t.run('DELETE FROM cash_shift_count')).toThrow('regla 2');
  });

  it.each([
    ['falta un medio', [count(CASH, '0')], 'INVALID_COUNTS'],
    ['repite un medio', [count(CASH, '0'), count(CASH, '0')], 'INVALID_COUNTS'],
    [
      'sobra uno desactivado',
      [count(CASH, '0'), count(CARD, '0'), count(OLD, '0')],
      'INVALID_COUNTS',
    ],
    ['negativo', [count(CASH, '-1'), count(CARD, '0')], 'INVALID_AMOUNT'],
    [
      'billetes que no suman',
      [{ ...count(CASH, '1'), denominations: { '50': 1 } }, count(CARD, '0')],
      'INVALID_AMOUNT',
    ],
    [
      'billetes en tarjeta',
      [count(CASH, '0'), { ...count(CARD, '50'), denominations: { '50': 1 } }],
      'INVALID_AMOUNT',
    ],
  ])('no cierra si %s, y no escribe nada', async (_name, counts, code) => {
    const t = setup();
    const shift = await openShift(t.db, clock, {
      userId: ANA,
      openingCash: '0',
    });
    await expect(
      closeShift(t.db, clock, { ...shift, userId: ANA, counts }),
    ).rejects.toMatchObject({ code });
    expect((await shiftState(t.db)).shift?.id).toBe(shift.shiftId);
    expect(t.events()).toHaveLength(1);
    expect(t.rows('SELECT * FROM cash_shift_count')).toEqual([]);
  });

  it('si el evento no se puede escribir, el turno sigue abierto', async () => {
    const t = setup();
    const shift = await openShift(t.db, clock, {
      userId: ANA,
      openingCash: '0',
    });
    t.raw.exec(
      `CREATE TRIGGER rompe BEFORE INSERT ON outbox
       BEGIN SELECT RAISE(ABORT, 'disco lleno'); END`,
    );
    await expect(
      closeShift(t.db, clock, {
        ...shift,
        userId: ANA,
        counts: [count(CASH, '0'), count(CARD, '0')],
      }),
    ).rejects.toThrow('disco lleno');
    expect((await shiftState(t.db)).shift?.id).toBe(shift.shiftId);
  });

  it('cuenta un medio desactivado durante el turno si tuvo ventas', async () => {
    const t = setup();
    await openShift(t.db, clock, { userId: ANA, openingCash: '0' });
    await t.sell(ANA, CARD);
    t.run('UPDATE payment_method SET active = 0 WHERE id = ?', CARD);
    const { shift } = await shiftState(t.db);
    expect(shift?.methods.map((m) => m.id)).toEqual([CASH, CARD]);
  });

  it('la base exige un medio en efectivo; sin base se puede abrir', async () => {
    const t = setup();
    t.run('UPDATE payment_method SET active = 0 WHERE id = ?', CASH);
    await expect(
      openShift(t.db, clock, { userId: ANA, openingCash: '1' }),
    ).rejects.toMatchObject({ code: 'NO_CASH_METHOD' });
    await openShift(t.db, clock, { userId: ANA, openingCash: '0' });
  });

  it.each(['', '-1', '1.234', '1e3', '1'.repeat(13)])(
    'base inválida «%s»',
    async (openingCash) => {
      const t = setup();
      await expect(
        openShift(t.db, clock, { userId: ANA, openingCash }),
      ).rejects.toBeInstanceOf(ShiftError);
      expect(t.events()).toEqual([]);
    },
  );
});

describe('entradas y salidas de efectivo', () => {
  const zero = [count(CASH, '0'), count(CARD, '0')];
  /** Turno de Ana abierto con base 50.000, y un movimiento que se puede variar. */
  async function open(t: ReturnType<typeof setup>) {
    const { shiftId } = await openShift(t.db, clock, {
      userId: ANA,
      openingCash: '50000',
    });
    const move = (patch: Partial<CashMovementRequest> = {}, desk = t.desk) =>
      desk.move({
        movementId: newId(),
        shiftId,
        userId: ANA,
        pin: PIN,
        type: 'CASH_OUT',
        amount: '12000.5',
        reason: 'SUPPLIER_PAYMENT',
        note: ' Panadería ',
        ...patch,
      });
    return { shiftId, move };
  }
  const saved = { ok: true, value: { drawer: 'none' } };

  it('suman y restan en lo esperado del efectivo, y no en los demás medios', async () => {
    const t = setup();
    const { shiftId, move } = await open(t);
    expect(await move()).toEqual(saved);
    expect(
      await move({
        type: 'CASH_IN',
        amount: '20000',
        reason: 'ADD_CHANGE',
        note: null,
      }),
    ).toEqual(saved);
    await t.sell(ANA);
    const closed = await closeShift(t.db, clock, {
      shiftId,
      userId: ANA,
      counts: zero,
    });
    expect(closed).toMatchObject({
      cashIn: '20000.00',
      cashOut: '12000.50',
      // 50.000 + 2.000,10 + 20.000 − 12.000,50
      lines: [{ expected: '59999.60' }, { expected: '0.00' }],
    });
    const event = t.events()[1];
    expect(event).toMatchObject({
      eventType: 'CashMovementRecorded',
      aggregateType: 'CashMovement',
      payload: {
        movementId: event?.aggregateId,
        shiftId,
        userId: ANA,
        type: 'CASH_OUT',
        amount: '12000.50',
        reason: 'SUPPLIER_PAYMENT',
        note: 'Panadería',
      },
    });
  });

  it('los de un turno no cuentan en el siguiente', async () => {
    const t = setup();
    const { shiftId, move } = await open(t);
    await move();
    await closeShift(t.db, clock, { shiftId, userId: ANA, counts: zero });
    const next = await openShift(t.db, clock, {
      userId: ANA,
      openingCash: '0',
    });
    const closed = await closeShift(t.db, clock, {
      ...next,
      userId: ANA,
      counts: zero,
    });
    expect(closed).toMatchObject({
      cashOut: '0.00',
      lines: [{ expected: '0.00' }, {}],
    });
  });

  it('una salida mayor que lo que hay se registra sin avisar; lo esperado queda negativo', async () => {
    const t = setup();
    const { shiftId, move } = await open(t);
    expect(await move({ amount: '80000' })).toEqual(saved);
    const closed = await closeShift(t.db, clock, {
      shiftId,
      userId: ANA,
      counts: zero,
    });
    expect(closed.lines[0]).toMatchObject({
      expected: '-30000.00',
      difference: '30000.00',
    });
  });

  it('repetir el mismo id no registra otro, ni después de cerrar; con otros datos avisa', async () => {
    const t = setup();
    const { shiftId, move } = await open(t);
    const movementId = newId();
    await move({ movementId });
    expect(await move({ movementId })).toEqual(saved);
    expect(await move({ movementId, amount: '1' })).toEqual({
      ok: false,
      failure: 'ALREADY_RECORDED',
    });
    await closeShift(t.db, clock, { shiftId, userId: ANA, counts: zero });
    expect(await move({ movementId })).toEqual(saved);
    expect(await move()).toEqual({ ok: false, failure: 'NOT_OPEN' });
    expect(t.rows('SELECT id FROM cash_movement')).toEqual([
      { id: movementId },
    ]);
    expect(t.events().map((e) => e.eventType)).toEqual([
      'ShiftOpened',
      'CashMovementRecorded',
      'ShiftClosed',
    ]);
  });

  it('exige PIN; otro cajero no registra en ese turno, un supervisor sí', async () => {
    const t = setup();
    const { move } = await open(t);
    expect(await move({ pin: '000001' })).toMatchObject({
      failure: 'WRONG_PIN',
    });
    expect(await move({ userId: BETO })).toMatchObject({
      failure: 'SHIFT_OF_ANOTHER_CASHIER',
    });
    expect(await move({ userId: SARA })).toEqual(saved);
    seedPosUser(t.raw, {
      id: id(204),
      name: 'Dora',
      rules: [{ action: ['open', 'close'], subject: 'CashShift' }],
      pinHash,
    });
    expect(await move({ userId: id(204) })).toMatchObject({
      failure: 'NOT_ALLOWED',
    });
    expect(t.rows('SELECT user_id FROM cash_movement')).toEqual([
      { user_id: SARA },
    ]);
  });

  it.each([
    [{ reason: 'ADD_CHANGE' }, 'INVALID_MOVEMENT'],
    [{ type: 'CASH_IN' }, 'INVALID_MOVEMENT'],
    [{ type: 'toString' }, 'INVALID_MOVEMENT'],
    [{ note: '  ' }, 'INVALID_MOVEMENT'],
    [{ note: 5 }, 'INVALID_MOVEMENT'],
    [{ note: 'x'.repeat(201) }, 'INVALID_MOVEMENT'],
    [{ movementId: 'x' }, 'INVALID_MOVEMENT'],
    [{ amount: '0.00' }, 'INVALID_AMOUNT'],
    [{ amount: '-5' }, 'INVALID_AMOUNT'],
    [{ amount: 5 }, 'INVALID_AMOUNT'],
    [{ shiftId: newId() }, 'NOT_OPEN'],
  ])('rechaza %o sin escribir nada', async (patch, failure) => {
    const t = setup();
    const { move } = await open(t);
    expect(await move(patch as never)).toEqual({ ok: false, failure });
    expect(t.rows('SELECT * FROM cash_movement')).toEqual([]);
    expect(t.events()).toHaveLength(1);
  });

  it('sin un medio en efectivo no hay dónde sumarlo', async () => {
    const t = setup();
    t.run('UPDATE payment_method SET active = 0 WHERE id = ?', CASH);
    const { shiftId } = await openShift(t.db, clock, {
      userId: ANA,
      openingCash: '0',
    });
    expect(
      await t.desk.move({
        movementId: newId(),
        shiftId,
        userId: ANA,
        pin: PIN,
        type: 'CASH_OUT',
        amount: '1',
        reason: 'WITHDRAWAL',
      }),
    ).toEqual({ ok: false, failure: 'NO_CASH_METHOD' });
  });

  it('abre el cajón una vez, después de guardar; si falla, el movimiento queda', async () => {
    const t = setup();
    const { move } = await open(t);
    const drawer = { fails: false, seen: [] as number[] };
    const desk = createShiftDesk(t.db, clock, undefined, async () => {
      drawer.seen.push(t.rows('SELECT id FROM cash_movement').length);
      if (drawer.fails) throw new Error('impresora apagada');
      return 'opened';
    });
    const movementId = newId();
    expect(await move({ movementId }, desk)).toEqual({
      ok: true,
      value: { drawer: 'opened' },
    });
    await move({ movementId }, desk);
    await move({ amount: '0' }, desk);
    drawer.fails = true;
    expect(await move({}, desk)).toEqual({
      ok: true,
      value: { drawer: 'failed' },
    });
    expect(drawer.seen).toEqual([1, 2]);
  });

  it('se registra con el reloj mal o la base vieja: el dinero ya se movió', async () => {
    const t = setup();
    const { move } = await open(t);
    t.run(
      'UPDATE sync_state SET clock_skew_ms = 86400000, stale_since = ?',
      NOW.toISOString(),
    );
    await expect(
      t.db.transaction((tx) => registerProblem(tx, NOW)),
    ).resolves.not.toBeNull();
    expect(await move()).toEqual(saved);
  });

  it('no se editan ni se borran (regla 2), y sin evento no quedan (regla 4)', async () => {
    const t = setup();
    const { move } = await open(t);
    await move();
    expect(() => t.run("UPDATE cash_movement SET amount = '1'")).toThrow(
      'regla 2',
    );
    expect(() => t.run('DELETE FROM cash_movement')).toThrow('regla 2');
    t.raw.exec(
      `CREATE TRIGGER rompe BEFORE INSERT ON outbox
       BEGIN SELECT RAISE(ABORT, 'disco lleno'); END`,
    );
    expect(await move()).toEqual({ ok: false, failure: 'STORAGE' });
    expect(t.rows('SELECT id FROM cash_movement')).toHaveLength(1);
  });
});

describe('ventas y cajón con turnos', () => {
  it('sin turno no vende y no gasta consecutivo; otro cajero tampoco, un supervisor sí', async () => {
    const t = setup();
    await expect(t.sell(ANA)).rejects.toMatchObject({ code: 'SHIFT_REQUIRED' });
    await openShift(t.db, clock, { userId: ANA, openingCash: '0' });
    await expect(t.sell(BETO)).rejects.toMatchObject({
      code: 'SHIFT_OF_ANOTHER_CASHIER',
    });
    await t.sell(SARA);
    expect((await t.sell(ANA)).documentNumber).toBe('CJ2');
  });

  it('un reintento de una venta ya cerrada responde aunque el turno se haya cerrado', async () => {
    const t = setup();
    const shift = await openShift(t.db, clock, {
      userId: ANA,
      openingCash: '0',
    });
    const request = {
      saleId: newId(),
      cashierId: ANA,
      lines: [{ variantId: WATER, quantity: '1' }],
      payment: { paymentMethodId: CASH },
    };
    const ctx = { terminalId: TERMINAL, now: clock.now };
    await completeSale(t.db, ctx, request);
    await closeShift(t.db, clock, {
      ...shift,
      userId: ANA,
      counts: [count(CASH, '2000.10'), count(CARD, '0')],
    });
    await expect(completeSale(t.db, ctx, request)).resolves.toMatchObject({
      replayed: true,
    });
  });

  it('vende sin turno si el servidor aún no lo anuncia o la caja no tiene usuarios', async () => {
    const old = setup({ shifts: false });
    await old.sell(ANA);
    expect(old.events()[0]?.payload).toMatchObject({ shiftId: null });
    expect(await shiftState(old.db)).toMatchObject({ enabled: false });
    await expect(
      openShift(old.db, clock, { userId: ANA, openingCash: '0' }),
    ).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    await setup({ users: false }).sell(ANA);
  });

  it('una apertura del cajón queda en el turno abierto', async () => {
    const t = setup();
    const { shiftId } = await openShift(t.db, clock, {
      userId: ANA,
      openingCash: '0',
    });
    await recordDrawerOpening(t.db, clock, {
      userId: BETO,
      printerId: 'caja',
      reason: 'GIVE_CHANGE',
    });
    expect(t.rows('SELECT shift_id FROM drawer_opening')).toEqual([
      { shift_id: shiftId },
    ]);
    expect(t.events()[1]?.payload).toMatchObject({ shiftId });
  });
});

describe('createShiftDesk', () => {
  const counts = [count(CASH, '0'), count(CARD, '0')];

  it('abre y cierra con PIN; otro cajero no puede cerrar, un supervisor sí', async () => {
    const t = setup();
    expect(
      await t.desk.open({ userId: ANA, pin: '000001', openingCash: '0' }),
    ).toMatchObject({ ok: false, failure: 'WRONG_PIN' });
    expect(
      await t.desk.open({ userId: ANA, pin: PIN, openingCash: '50000' }),
    ).toEqual({ ok: true, value: null });
    const state = await t.desk.state();
    if (!state.ok || !state.value.shift) throw new Error('sin turno');
    const { shift } = state.value;
    expect(shift).toMatchObject({
      openedByName: 'Ana',
      openingCash: '50000.00',
    });
    const close = (userId: string) =>
      t.desk.close({ shiftId: shift.id, userId, pin: PIN, counts });
    expect(await close(BETO)).toMatchObject({
      ok: false,
      failure: 'NOT_ALLOWED',
    });
    expect(await close(SARA)).toMatchObject({ ok: true });
    expect(t.rows('SELECT closed_by FROM cash_shift')).toEqual([
      { closed_by: SARA },
    ]);
  });

  it.each([
    ['desactivado', 'UPDATE pos_user SET active = 0 WHERE id = ?'],
    ['sin PIN', 'UPDATE pos_user SET pin_hash = NULL WHERE id = ?'],
    ['sin rol', 'DELETE FROM pos_user_role WHERE user_id = ?'],
  ])(
    'dueño %s: otro cajero cierra con nota y la caja vuelve a vender',
    async (_name, sql) => {
      const t = setup();
      const { shiftId } = await openShift(t.db, clock, {
        userId: ANA,
        openingCash: '0',
      });
      t.run(sql, ANA);
      await expect(t.sell(BETO)).rejects.toMatchObject({
        code: 'SHIFT_OF_ANOTHER_CASHIER',
      });
      const close = (userId: string, notes?: string) =>
        t.desk.close({ shiftId, userId, pin: PIN, counts, notes });
      expect(await close(BETO, '  ')).toEqual({
        ok: false,
        failure: 'NOTES_REQUIRED',
      });
      expect(await close(BETO, 'Ana ya no trabaja aquí')).toMatchObject({
        ok: true,
      });
      expect(t.events()[1]?.payload).toMatchObject({
        closedBy: BETO,
        notes: 'Ana ya no trabaja aquí',
      });
      await t.desk.open({ userId: BETO, pin: PIN, openingCash: '0' });
      await t.sell(BETO);
    },
  );

  it('dueño desactivado: un supervisor cierra sin nota; quien no maneja turnos no cierra', async () => {
    const t = setup();
    const { shiftId } = await openShift(t.db, clock, {
      userId: ANA,
      openingCash: '0',
    });
    t.run('UPDATE pos_user SET active = 0 WHERE id = ?', ANA);
    seedPosUser(t.raw, {
      id: id(204),
      name: 'Dora',
      rules: [{ action: 'create', subject: 'Sale' }],
      pinHash,
    });
    const close = (userId: string, notes?: string) =>
      t.desk.close({ shiftId, userId, pin: PIN, counts, notes });
    expect(await close(id(204), 'nota')).toMatchObject({
      failure: 'NOT_ALLOWED',
    });
    expect(await close(SARA)).toMatchObject({ ok: true });
  });

  it('no abre quien no podría cerrar su turno', async () => {
    const t = setup();
    seedPosUser(t.raw, {
      id: id(204),
      name: 'Dora',
      rules: [{ action: ['open', 'read'], subject: 'CashShift' }],
      pinHash,
    });
    expect(
      await t.desk.open({ userId: id(204), pin: PIN, openingCash: '0' }),
    ).toMatchObject({ ok: false, failure: 'NOT_ALLOWED' });
    expect(t.events()).toEqual([]);
  });

  it.each([
    ["stale_since = '2026-12-29T14:00:00.000Z'", 'STALE_LOCAL_DATA'],
    ['clock_skew_ms = 360000', 'CLOCK_SKEW'],
    ['clock_skew_ms = NULL', 'CLOCK_NOT_VERIFIED'],
    ["last_sync_at = '2026-12-29T18:00:00.000Z'", 'CLOCK_SKEW'],
    ['initial_pull_at = NULL', 'INITIAL_PULL_PENDING'],
  ])('con %s no abre, pero sí cierra', async (change, failure) => {
    const t = setup();
    const { shiftId } = await openShift(t.db, clock, {
      userId: ANA,
      openingCash: '0',
    });
    t.run(`UPDATE sync_state SET ${change}`);
    const who = { userId: ANA, pin: PIN };
    expect(await t.desk.close({ ...who, shiftId, counts })).toMatchObject({
      ok: true,
    });
    expect(await t.desk.open({ ...who, openingCash: '0' })).toEqual({
      ok: false,
      failure,
    });
  });

  it('el estado no revela lo vendido ni lo esperado (conteo a ciegas)', async () => {
    const t = setup();
    await t.desk.open({ userId: ANA, pin: PIN, openingCash: '0' });
    await t.sell(ANA);
    expect(JSON.stringify(await t.desk.state())).not.toContain('2000');
  });

  it('pedidos mal formados responden un fallo, no una excepción', async () => {
    const t = setup();
    for (const bad of [undefined, {}, { userId: ANA, pin: 1 }]) {
      expect((await t.desk.move(bad as never)).ok).toBe(false);
      expect((await t.desk.open(bad as never)).ok).toBe(false);
      expect((await t.desk.close(bad as never)).ok).toBe(false);
    }
    const who = { userId: ANA, pin: PIN };
    expect(await t.desk.open({ ...who, openingCash: 5 } as never)).toEqual({
      ok: false,
      failure: 'INVALID_AMOUNT',
    });
    expect(await t.desk.close({ ...who, counts: [null] } as never)).toEqual({
      ok: false,
      failure: 'INVALID_COUNTS',
    });
    expect(await t.desk.close({ ...who, shiftId: 'x', counts })).toEqual({
      ok: false,
      failure: 'NOT_OPEN',
    });
  });
});
