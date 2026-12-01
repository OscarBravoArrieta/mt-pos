// Caso de uso «vender» contra SQLite real (node:sqlite) con las migraciones
// locales del disco. Sin red: nada de esto llama al servidor (regla 1).
import type { DatabaseSync } from 'node:sqlite';
import { openNodeLocalDatabase } from '@mt-pos/pos-local-db/testing';
import { readOutboxEvent } from '@mt-pos/pos-sync';
import type { SaleCompletedPayload } from '@mt-pos/shared-contracts';
import { isUuidV7 } from '@mt-pos/shared-domain';
import {
  SaleError,
  completeSale,
  type CompleteSaleInput,
} from './complete-sale';

const TERMINAL = '0193a3e0-0000-7000-8000-00000000c001';
const BRANCH = '0193a3e0-0000-7000-8000-00000000c002';
const WAREHOUSE = '0193a3e0-0000-7000-8000-00000000c003';
const WATER = '0193a3e0-0000-7000-8000-00000000c004';
const CASH = '0193a3e0-0000-7000-8000-00000000c005';
const CARD = '0193a3e0-0000-7000-8000-00000000c006';
const CASHIER = '0193a3e0-0000-7000-8000-00000000c007';

const ctx = {
  terminalId: TERMINAL,
  now: () => new Date('2026-12-01T15:00:00.000Z'),
};

function enroll(
  raw: DatabaseSync,
  opts: { rangeTo?: number; online?: number; skewMs?: number | null } = {},
) {
  raw
    .prepare(
      'INSERT INTO terminal_config (id, terminal_id, branch_id, warehouse_id) VALUES (1, ?, ?, ?)',
    )
    .run(TERMINAL, BRANCH, WAREHOUSE);
  raw
    .prepare(
      'INSERT INTO sync_state (id, terminal_id, online, clock_skew_ms) VALUES (1, ?, ?, ?)',
    )
    .run(
      TERMINAL,
      opts.online ?? 1,
      opts.skewMs === undefined ? 0 : opts.skewMs,
    );
  raw
    .prepare(
      'INSERT INTO catalog_variant (id, sku, name, price) VALUES (?, ?, ?, ?)',
    )
    .run(WATER, 'AGUA-600', 'Agua 600 ml', '2000.00');
  raw
    .prepare(
      'INSERT INTO payment_method (id, code, name, type, allows_change) VALUES (?, ?, ?, ?, ?)',
    )
    .run(CASH, 'CASH', 'Efectivo', 'CASH', 1);
  raw
    .prepare(
      'INSERT INTO payment_method (id, code, name, type, allows_change) VALUES (?, ?, ?, ?, ?)',
    )
    .run(CARD, 'CARD', 'Tarjeta', 'CARD', 0);
  raw
    .prepare(
      `INSERT INTO numbering_cursor (numbering_range_id, document_type, prefix, range_to, next_number, valid_to)
     VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      '0193a3e0-0000-7000-8000-00000000c0a1',
      'POS_EQUIVALENT',
      'CJ1',
      opts.rangeTo ?? 5000,
      1,
      '2027-12-31',
    );
}

const buyWater = (quantity = '1', tendered?: string): CompleteSaleInput => ({
  cashierId: CASHIER,
  lines: [{ variantId: WATER, quantity }],
  payment: { paymentMethodId: CASH, tendered },
});

const count = (raw: DatabaseSync, table: string) =>
  (raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

describe('completeSale', () => {
  it('cierra la venta sin red: venta local, consecutivo y SaleCompleted en el outbox', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    const sale = await completeSale(db, ctx, buyWater('2', '5000'));

    expect(sale).toMatchObject({
      documentNumber: 'CJ11',
      total: '4000.00',
      change: '1000.00',
      isContingency: false,
    });
    expect(isUuidV7(sale.saleId)).toBe(true);
    expect(count(raw, 'sale')).toBe(1);
    expect(count(raw, 'sale_line')).toBe(1);
    expect(count(raw, 'sale_payment')).toBe(1);

    const row = raw.prepare('SELECT local_seq, payload FROM outbox').get() as {
      local_seq: number;
      payload: string;
    };
    const event = readOutboxEvent(row);
    expect(event).toMatchObject({
      eventType: 'SaleCompleted',
      aggregateId: sale.saleId,
      localSeq: 1,
      terminalId: TERMINAL,
    });
    const payload = event.payload as SaleCompletedPayload;
    expect(payload).toMatchObject({
      branchId: BRANCH,
      total: '4000.00',
      cashierId: CASHIER,
    });
    expect(payload.inventoryMovements).toEqual([
      expect.objectContaining({
        warehouseId: WAREHOUSE,
        variantId: WATER,
        quantity: '-2',
      }),
    ]);
    expect(payload.fiscalDocument).toMatchObject({
      prefix: 'CJ1',
      number: 1,
      type: 'POS_EQUIVALENT',
    });
    expect(payload.lines[0]).toMatchObject({
      description: 'Agua 600 ml',
      unitPrice: '2000.00',
      total: '4000.00',
    });
  });

  it('regla 6: ventas en paralelo toman consecutivos distintos y en orden', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    const sales = await Promise.all(
      [1, 2, 3].map(() => completeSale(db, ctx, buyWater())),
    );
    expect(sales.map((s) => s.documentNumber)).toEqual([
      'CJ11',
      'CJ12',
      'CJ13',
    ]);
  });

  it('al agotarse el rango sigue con el siguiente vigente; sin rangos, no vende ni escribe nada', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw, { rangeTo: 1 });
    raw
      .prepare(
        `INSERT INTO numbering_cursor (numbering_range_id, document_type, prefix, range_to, next_number, valid_to)
       VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        '0193a3e0-0000-7000-8000-00000000c0a2',
        'POS_EQUIVALENT',
        'CJ2',
        1,
        1,
        '2027-12-31',
      );

    expect((await completeSale(db, ctx, buyWater())).documentNumber).toBe(
      'CJ11',
    );
    expect((await completeSale(db, ctx, buyWater())).documentNumber).toBe(
      'CJ21',
    );
    await expect(completeSale(db, ctx, buyWater())).rejects.toMatchObject({
      code: 'NO_NUMBERING_RANGE',
    });
    expect(count(raw, 'sale')).toBe(2);
    expect(count(raw, 'outbox')).toBe(2);
  });

  it('un rango vencido (según la fecha local de Colombia) no se usa', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    raw.prepare(`UPDATE numbering_cursor SET valid_to = '2026-11-30'`).run();
    // 1 dic a las 3:00 a. m. UTC todavía es 30 nov en Colombia: el rango sigue vigente.
    const lateNight = {
      ...ctx,
      now: () => new Date('2026-12-01T03:00:00.000Z'),
    };
    expect((await completeSale(db, lateNight, buyWater())).documentNumber).toBe(
      'CJ11',
    );
    // A las 10:00 a. m. UTC ya es 1 dic en Colombia: vencido.
    await expect(completeSale(db, ctx, buyWater())).rejects.toMatchObject({
      code: 'NO_NUMBERING_RANGE',
    });
  });

  it('bloquea la venta si el reloj se desfasó más de 5 minutos, sin escribir nada', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw, { skewMs: 6 * 60_000 });
    await expect(completeSale(db, ctx, buyWater())).rejects.toMatchObject({
      code: 'CLOCK_SKEW',
    });
    expect(count(raw, 'outbox')).toBe(0);
    expect(
      raw.prepare('SELECT next_number FROM numbering_cursor').get(),
    ).toEqual({ next_number: 1 });
  });

  it('sin red, el documento sale marcado en contingencia', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw, { online: 0 });
    expect((await completeSale(db, ctx, buyWater())).isContingency).toBe(true);
  });

  it('un error no consume el consecutivo ni deja nada escrito', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    await expect(
      completeSale(db, ctx, {
        ...buyWater(),
        lines: [
          { variantId: '0193a3e0-0000-7000-8000-0000000000ff', quantity: '1' },
        ],
      }),
    ).rejects.toMatchObject({ code: 'UNKNOWN_VARIANT' });
    await expect(
      completeSale(db, ctx, buyWater('1', '1500')),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_PAYMENT' });
    await expect(
      completeSale(db, ctx, {
        ...buyWater('1', '5000'),
        payment: { paymentMethodId: CARD, tendered: '5000' },
      }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_PAYMENT' });
    expect(count(raw, 'sale')).toBe(0);
    expect(count(raw, 'outbox')).toBe(0);
    expect((await completeSale(db, ctx, buyWater())).documentNumber).toBe(
      'CJ11',
    );
  });

  it('rechaza una caja sin enrolar y una venta vacía', async () => {
    const { db } = openNodeLocalDatabase();
    await expect(completeSale(db, ctx, buyWater())).rejects.toMatchObject({
      code: 'NOT_ENROLLED',
    });
    await expect(
      completeSale(db, ctx, { ...buyWater(), lines: [] }),
    ).rejects.toBeInstanceOf(SaleError);
  });

  it('reloj: sin ninguna medición contra el servidor, no vende', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw, { skewMs: null });
    await expect(completeSale(db, ctx, buyWater())).rejects.toMatchObject({
      code: 'CLOCK_NOT_VERIFIED',
    });
  });

  it('reloj: si retrocedió frente a la última venta, no vende aunque no haya red', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw, { online: 0 });
    await completeSale(db, ctx, buyWater());
    // La batería del BIOS se agotó: el equipo amanece en el año 2000.
    const y2k = { ...ctx, now: () => new Date('2000-01-01T12:00:00.000Z') };
    await expect(completeSale(db, y2k, buyWater())).rejects.toMatchObject({
      code: 'CLOCK_SKEW',
    });
  });

  it('un rango que aún no empieza su vigencia no se usa', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    raw.prepare(`UPDATE numbering_cursor SET valid_from = '2027-01-01'`).run();
    await expect(completeSale(db, ctx, buyWater())).rejects.toMatchObject({
      code: 'NO_NUMBERING_RANGE',
    });
  });

  it('valida datos antes de consumir el consecutivo (cajero, cantidad, valor recibido)', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    await expect(
      completeSale(db, ctx, { ...buyWater(), cashierId: 'usuario-1' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      completeSale(db, ctx, buyWater('1.23456')),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(
      completeSale(db, ctx, buyWater('1', 'mil')),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(
      raw.prepare('SELECT next_number FROM numbering_cursor').get(),
    ).toEqual({
      next_number: 1,
    });
  });

  it('la venta usa una sola hora: issuedAt del documento = occurredAt del evento', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    let t = Date.parse('2026-12-01T04:59:59.900Z'); // 11:59:59 p. m. en Colombia
    const ticking = { ...ctx, now: () => new Date((t += 200)) };
    await completeSale(db, ticking, buyWater());
    const row = raw.prepare('SELECT local_seq, payload FROM outbox').get() as {
      local_seq: number;
      payload: string;
    };
    const event = readOutboxEvent(row);
    expect(
      (event.payload as SaleCompletedPayload).fiscalDocument.issuedAt,
    ).toBe(event.occurredAt);
  });
});
