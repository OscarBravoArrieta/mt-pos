// Caso de uso «vender» contra SQLite real (node:sqlite) con las migraciones
// locales del disco. Sin red: nada de esto llama al servidor (regla 1).
import type { DatabaseSync } from 'node:sqlite';
import { Decimal } from 'decimal.js';
import {
  openNodeLocalDatabase,
  seedPosUser,
} from '@mt-pos/pos-local-db/testing';
import { SYSTEM_ROLES } from '@mt-pos/shared-authz';
import { readOutboxEvent } from '@mt-pos/pos-sync';
import type { SaleCompletedPayload } from '@mt-pos/shared-contracts';
import { isUuidV7, newId } from '@mt-pos/shared-domain';
import {
  SaleError,
  completeSale,
  findCompletedSale,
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
  opts: {
    rangeTo?: number;
    online?: number;
    skewMs?: number | null;
    initialPullAt?: string | null;
  } = {},
) {
  raw
    .prepare(
      'INSERT INTO terminal_config (id, terminal_id, branch_id, warehouse_id) VALUES (1, ?, ?, ?)',
    )
    .run(TERMINAL, BRANCH, WAREHOUSE);
  raw
    .prepare(
      'INSERT INTO sync_state (id, terminal_id, online, clock_skew_ms, initial_pull_at) VALUES (1, ?, ?, ?, ?)',
    )
    .run(
      TERMINAL,
      opts.online ?? 1,
      opts.skewMs === undefined ? 0 : opts.skewMs,
      opts.initialPullAt === undefined
        ? '2026-12-01T00:00:00.000Z'
        : opts.initialPullAt,
    );
  raw
    .prepare(
      'INSERT INTO catalog_variant (id, sku, name, price) VALUES (?, ?, ?, ?)',
    )
    .run(WATER, 'AGUA-600', 'Agua 600 ml', '2000.00');
  seedPosUser(raw, {
    id: CASHIER,
    name: 'Ana Cajera',
    rules: SYSTEM_ROLES.cajero,
  });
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
  saleId: newId(),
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

  it('una caja que aún no recibió usuarios por pull vende sin exigir permisos', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    // Base del cliente sin la migración de usuarios, o caja actualizada sin red.
    raw.exec(
      'DELETE FROM pos_user_role; DELETE FROM pos_role; DELETE FROM pos_user;',
    );
    const sale = await completeSale(db, ctx, buyWater('1', '2000'));
    expect(sale.documentNumber).toBe('CJ11');
    expect(count(raw, 'sale')).toBe(1);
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

  it('enrolada sin su primera descarga completa: no vende ni consume consecutivo, aunque no haya red', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw, { initialPullAt: null, online: 0 });
    await expect(completeSale(db, ctx, buyWater())).rejects.toMatchObject({
      code: 'INITIAL_PULL_PENDING',
    });
    expect(count(raw, 'sale')).toBe(0);
    expect(count(raw, 'outbox')).toBe(0);
    expect(
      raw.prepare('SELECT next_number FROM numbering_cursor').get(),
    ).toEqual({ next_number: 1 });
    // Terminada la descarga, vende sin red.
    raw
      .prepare(
        "UPDATE sync_state SET initial_pull_at = '2026-12-01T00:00:00.000Z' WHERE id = 1",
      )
      .run();
    expect((await completeSale(db, ctx, buyWater())).documentNumber).toBe(
      'CJ11',
    );
  });

  it('base restaurada de una copia vieja: no vende ni consume consecutivo', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    raw
      .prepare(
        "UPDATE sync_state SET stale_since = '2026-12-14T15:00:00Z', stale_local_seq = 3, stale_server_seq = '40' WHERE id = 1",
      )
      .run();
    await expect(completeSale(db, ctx, buyWater())).rejects.toMatchObject({
      code: 'STALE_LOCAL_DATA',
    });
    expect(count(raw, 'sale')).toBe(0);
    expect(count(raw, 'outbox')).toBe(0);
    expect(
      raw.prepare('SELECT next_number FROM numbering_cursor').get(),
    ).toEqual({ next_number: 1 });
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

// Impuestos en la caja (regla 10). Casos de docs/specs/motor-impuestos.md §6.
describe('completeSale con impuestos', () => {
  const IVA = '0193a3e0-0000-7000-8000-00000000d001';
  const IVA_19 = '0193a3e0-0000-7000-8000-00000000d002';
  const IVA_19_2027 = '0193a3e0-0000-7000-8000-00000000d003';
  const BOLSA_TAX = '0193a3e0-0000-7000-8000-00000000d004';
  const BOLSA_2025 = '0193a3e0-0000-7000-8000-00000000d005';
  const BOLSA_2026 = '0193a3e0-0000-7000-8000-00000000d006';
  const GASEOSA = '0193a3e0-0000-7000-8000-00000000d007';
  const BOLSA = '0193a3e0-0000-7000-8000-00000000d008';

  /** Tarifa con vigencia en medianoche de Colombia (UTC−5). */
  function rate(
    raw: DatabaseSync,
    r: {
      id: string;
      taxId: string;
      taxCode: string;
      calculation: 'PERCENT' | 'PER_UNIT';
      rate?: string;
      amountPerUnit?: string;
      seriesCode?: string;
      from: string;
      to?: string;
      active?: number;
      kind?: string;
      unitBasis?: string;
    },
  ) {
    raw
      .prepare(
        `INSERT INTO tax_rate (id, tax_id, tax_code, kind, dian_tax_code, name, calculation,
           rate, amount_per_unit, unit_basis, series_code, valid_from, valid_to, active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        r.id,
        r.taxId,
        r.taxCode,
        r.kind ?? (r.taxCode === 'IVA' ? 'VAT' : 'CONSUMPTION'),
        r.taxCode === 'IVA' ? '01' : '22',
        r.taxCode,
        r.calculation,
        r.rate ?? null,
        r.amountPerUnit ?? null,
        r.unitBasis ?? null,
        r.seriesCode ?? null,
        `${r.from}T05:00:00.000Z`,
        r.to ? `${r.to}T05:00:00.000Z` : null,
        r.active ?? 1,
      );
  }

  function product(
    raw: DatabaseSync,
    id: string,
    sku: string,
    price: string,
    taxes: [string, string][],
  ) {
    raw
      .prepare(
        'INSERT INTO catalog_variant (id, sku, name, price) VALUES (?, ?, ?, ?)',
      )
      .run(id, sku, sku, price);
    for (const [taxId, rateId] of taxes) {
      raw
        .prepare(
          'INSERT INTO variant_tax (variant_id, tax_id, rate_id) VALUES (?, ?, ?)',
        )
        .run(id, taxId, rateId);
    }
  }

  function setupTaxes() {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    rate(raw, {
      id: IVA_19,
      taxId: IVA,
      taxCode: 'IVA',
      calculation: 'PERCENT',
      rate: '19.0000',
      seriesCode: 'IVA_19',
      from: '2017-01-01',
      to: '2027-01-01',
    });
    // Versión futura de la misma serie (dato de prueba: 20 % desde 2027).
    rate(raw, {
      id: IVA_19_2027,
      taxId: IVA,
      taxCode: 'IVA',
      calculation: 'PERCENT',
      rate: '20.0000',
      seriesCode: 'IVA_19',
      from: '2027-01-01',
    });
    rate(raw, {
      id: BOLSA_2025,
      taxId: BOLSA_TAX,
      taxCode: 'INC_BOLSA',
      calculation: 'PER_UNIT',
      amountPerUnit: '70.0000',
      seriesCode: 'INC_BOLSA',
      from: '2025-01-01',
      to: '2026-01-01',
    });
    rate(raw, {
      id: BOLSA_2026,
      taxId: BOLSA_TAX,
      taxCode: 'INC_BOLSA',
      calculation: 'PER_UNIT',
      amountPerUnit: '73.0000',
      unitBasis: 'unidad',
      seriesCode: 'INC_BOLSA',
      from: '2026-01-01',
    });
    product(raw, GASEOSA, 'GASEOSA', '2380.00', [[IVA, IVA_19]]);
    // Caso 12: el producto apunta a la bolsa de 2025 y vende en 2026.
    product(raw, BOLSA, 'BOLSA', '73.00', [[BOLSA_TAX, BOLSA_2025]]);
    return { db, raw };
  }

  const buy = (
    lines: [string, string][],
    tendered?: string,
  ): CompleteSaleInput => ({
    saleId: newId(),
    cashierId: CASHIER,
    lines: lines.map(([variantId, quantity]) => ({ variantId, quantity })),
    payment: { paymentMethodId: CASH, tendered },
  });

  const payloadOf = (raw: DatabaseSync) =>
    readOutboxEvent(
      raw.prepare('SELECT local_seq, payload FROM outbox').get() as {
        local_seq: number;
        payload: string;
      },
    ).payload as SaleCompletedPayload;

  it('caso 1: $2.380 con IVA 19 % incluido → base 2000, IVA 380', async () => {
    const { db, raw } = setupTaxes();
    const sale = await completeSale(db, ctx, buy([[GASEOSA, '1']]));

    expect(sale.total).toBe('2380.00');
    const payload = payloadOf(raw);
    expect(payload).toMatchObject({
      subtotal: '2000.00',
      taxTotal: '380.00',
      total: '2380.00',
    });
    expect(payload.lines[0]?.taxes).toEqual([
      expect.objectContaining({
        taxId: IVA,
        rate: '19.0000',
        amountPerUnit: null,
        base: '2000.00',
        taxableUnits: null,
        amount: '380.00',
        kind: 'VAT',
        dianTaxCode: '01',
      }),
    ]);
    // Copia local de la tarifa aplicada, igual a la del evento.
    expect(
      raw
        .prepare(
          'SELECT tax_code, kind, dian_tax_code, rate_id, calculation, rate, base, amount FROM sale_line_tax',
        )
        .all(),
    ).toEqual([
      {
        tax_code: 'IVA',
        kind: 'VAT',
        dian_tax_code: '01',
        rate_id: IVA_19,
        calculation: 'PERCENT',
        rate: '19.0000',
        base: '2000.00',
        amount: '380.00',
      },
    ]);
  });

  it('casos 7 y 12: la bolsa cobra la versión de su serie vigente ($73 en 2026)', async () => {
    const { db, raw } = setupTaxes();
    await completeSale(db, ctx, buy([[BOLSA, '2']]));

    const payload = payloadOf(raw);
    expect(payload).toMatchObject({
      subtotal: '0.00',
      taxTotal: '146.00',
      total: '146.00',
    });
    expect(payload.lines[0]?.taxes).toEqual([
      expect.objectContaining({
        taxId: BOLSA_TAX,
        kind: 'CONSUMPTION',
        dianTaxCode: '22',
        rate: null,
        amountPerUnit: '73.0000',
        taxableUnits: '2.0000',
        amount: '146.00',
        // Copia completa: la versión aplicada, no la asignada (2025).
        rateId: BOLSA_2026,
        calculation: 'PER_UNIT',
        unitBasis: 'unidad',
      }),
    ]);
    expect(
      raw.prepare('SELECT rate_id, unit_basis FROM sale_line_tax').get(),
    ).toEqual({
      rate_id: BOLSA_2026,
      unit_basis: 'unidad',
    });
  });

  it('canasta: agua excluida, gaseosa con IVA y bolsa con INC', async () => {
    const { db, raw } = setupTaxes();
    const sale = await completeSale(
      db,
      ctx,
      buy([
        [WATER, '1'],
        [GASEOSA, '1'],
        [BOLSA, '1'],
      ]),
    );

    expect(sale.total).toBe('4453.00');
    const payload = payloadOf(raw);
    expect(payload.taxTotal).toBe('453.00');
    expect(payload.lines.map((l) => l.taxes.length)).toEqual([0, 1, 1]);
    expect(
      payload.lines
        .reduce(
          (sum, l) => sum.plus(l.subtotal).plus(l.taxTotal),
          new Decimal(0),
        )
        .toFixed(2),
    ).toBe('4453.00');
  });

  it('una tarifa futura se aplica solo desde su fecha', async () => {
    const { db, raw } = setupTaxes();
    const newYear = {
      ...ctx,
      now: () => new Date('2027-01-01T05:00:00.000Z'), // 00:00 del 1 ene 2027
    };
    // El reloj de la caja «avanzó»: se ajusta la última sincronización.
    raw
      .prepare('UPDATE sync_state SET last_sync_at = ?')
      .run('2027-01-01T04:59:00.000Z');
    await completeSale(db, newYear, buy([[GASEOSA, '1']]));

    expect(payloadOf(raw).lines[0]?.taxes[0]).toMatchObject({
      rate: '20.0000',
    });
    expect(raw.prepare('SELECT rate_id FROM sale_line_tax').get()).toEqual({
      rate_id: IVA_19_2027,
    });
  });

  it('sin la tarifa asignada no vende ni consume el consecutivo', async () => {
    const { db, raw } = setupTaxes();
    raw
      .prepare(
        'INSERT INTO variant_tax (variant_id, tax_id, rate_id) VALUES (?, ?, ?)',
      )
      .run(WATER, IVA, '0193a3e0-0000-7000-8000-00000000d0ff');

    await expect(
      completeSale(db, ctx, buy([[WATER, '1']])),
    ).rejects.toMatchObject({ code: 'TAX_NOT_CONFIGURED' });
    expect(count(raw, 'sale')).toBe(0);
    expect(count(raw, 'outbox')).toBe(0);
    expect(
      raw.prepare('SELECT next_number FROM numbering_cursor').get(),
    ).toEqual({ next_number: 1 });
  });

  it('una tarifa borrada sin otra vigente en su serie bloquea la venta', async () => {
    const { db, raw } = setupTaxes();
    raw.prepare('UPDATE tax_rate SET active = 0 WHERE tax_id = ?').run(IVA);

    await expect(
      completeSale(db, ctx, buy([[GASEOSA, '1']])),
    ).rejects.toMatchObject({ code: 'TAX_NOT_CONFIGURED' });
  });

  it('el impuesto de una línea es un hecho inmutable (regla 2)', async () => {
    const { db, raw } = setupTaxes();
    await completeSale(db, ctx, buy([[GASEOSA, '1']]));
    expect(() =>
      raw.prepare("UPDATE sale_line_tax SET amount = '0'").run(),
    ).toThrow(/inmutable/);
    expect(() => raw.prepare('DELETE FROM sale_line_tax').run()).toThrow(
      /inmutable/,
    );
  });

  it('caso 10: 23:59:59 del 31 dic aplica todavía la tarifa vieja', async () => {
    const { db, raw } = setupTaxes();
    const lastSecond = {
      ...ctx,
      now: () => new Date('2027-01-01T04:59:59.000Z'), // 23:59:59 del 31 dic 2026
    };
    raw
      .prepare('UPDATE sync_state SET last_sync_at = ?')
      .run('2027-01-01T04:59:00.000Z');
    await completeSale(db, lastSecond, buy([[GASEOSA, '1']]));

    expect(
      raw.prepare('SELECT rate_id, rate FROM sale_line_tax').get(),
    ).toEqual({ rate_id: IVA_19, rate: '19.0000' });
  });

  it('la versión asignada borrada no bloquea si su serie tiene otra vigente', async () => {
    const { db, raw } = setupTaxes();
    raw.prepare('UPDATE tax_rate SET active = 0 WHERE id = ?').run(BOLSA_2025);
    await completeSale(db, ctx, buy([[BOLSA, '1']]));

    expect(
      raw.prepare('SELECT rate_id, amount FROM sale_line_tax').get(),
    ).toEqual({ rate_id: BOLSA_2026, amount: '73.00' });
  });

  it('caso 6: IVA 0 % deja copia con 0.00; el excluido no deja filas', async () => {
    const { db, raw } = setupTaxes();
    const IVA_0 = '0193a3e0-0000-7000-8000-00000000d009';
    const EXENTO = '0193a3e0-0000-7000-8000-00000000d00a';
    rate(raw, {
      id: IVA_0,
      taxId: IVA,
      taxCode: 'IVA',
      calculation: 'PERCENT',
      rate: '0.0000',
      seriesCode: 'IVA_0',
      from: '2017-01-01',
    });
    product(raw, EXENTO, 'EXENTO', '8500.00', [[IVA, IVA_0]]);
    await completeSale(
      db,
      ctx,
      buy([
        [EXENTO, '1'],
        [WATER, '1'],
      ]),
    );

    expect(
      raw.prepare('SELECT rate, base, amount FROM sale_line_tax').all(),
    ).toEqual([{ rate: '0.0000', base: '8500.00', amount: '0.00' }]);
    expect(payloadOf(raw).lines.map((l) => l.taxes.length)).toEqual([1, 0]);
  });

  it('caso 4: pesado 0,735 kg × $12.990 → base 8023.23, IVA 1524.42', async () => {
    const { db, raw } = setupTaxes();
    const QUESO = '0193a3e0-0000-7000-8000-00000000d00b';
    product(raw, QUESO, 'QUESO', '12990.00', [[IVA, IVA_19]]);
    const sale = await completeSale(db, ctx, buy([[QUESO, '0.735']]));

    expect(sale.total).toBe('9547.65');
    expect(payloadOf(raw).lines[0]?.taxes[0]).toMatchObject({
      base: '8023.23',
      amount: '1524.42',
    });
    expect(raw.prepare('SELECT base, amount FROM sale_line_tax').get()).toEqual(
      { base: '8023.23', amount: '1524.42' },
    );
  });

  it('precio sin impuestos: $2.000 + IVA 19 % → total 2380', async () => {
    const { db, raw } = setupTaxes();
    const NETO = '0193a3e0-0000-7000-8000-00000000d00c';
    product(raw, NETO, 'NETO', '2000.00', [[IVA, IVA_19]]);
    raw
      .prepare('UPDATE catalog_variant SET price_includes_tax = 0 WHERE id = ?')
      .run(NETO);
    const sale = await completeSale(db, ctx, buy([[NETO, '1']]));

    expect(sale.total).toBe('2380.00');
    expect(payloadOf(raw)).toMatchObject({
      subtotal: '2000.00',
      taxTotal: '380.00',
    });
  });

  it('dos versiones vigentes a la vez en la serie bloquean la venta', async () => {
    const { db, raw } = setupTaxes();
    rate(raw, {
      id: '0193a3e0-0000-7000-8000-00000000d00d',
      taxId: IVA,
      taxCode: 'IVA',
      calculation: 'PERCENT',
      rate: '18.0000',
      seriesCode: 'IVA_19',
      from: '2026-06-01',
    });

    await expect(
      completeSale(db, ctx, buy([[GASEOSA, '1']])),
    ).rejects.toMatchObject({ code: 'TAX_NOT_CONFIGURED' });
    expect(count(raw, 'sale')).toBe(0);
    expect(
      raw.prepare('SELECT next_number FROM numbering_cursor').get(),
    ).toEqual({ next_number: 1 });
  });

  it('una clase de impuesto desconocida (servidor más nuevo) bloquea la venta', async () => {
    const { db, raw } = setupTaxes();
    raw.prepare("UPDATE tax_rate SET kind = 'FUTURO' WHERE id = ?").run(IVA_19);

    await expect(
      completeSale(db, ctx, buy([[GASEOSA, '1']])),
    ).rejects.toMatchObject({ code: 'TAX_NOT_CONFIGURED' });
  });

  it('caso 19: el INC por unidad no puede superar el precio con impuestos', async () => {
    const { db, raw } = setupTaxes();
    raw
      .prepare("UPDATE catalog_variant SET price = '50.00' WHERE id = ?")
      .run(BOLSA);

    await expect(
      completeSale(db, ctx, buy([[BOLSA, '1']])),
    ).rejects.toMatchObject({ code: 'TAX_EXCEEDS_PRICE' });
    expect(count(raw, 'sale')).toBe(0);
  });
});

// Ventas idempotentes (docs/arquitectura.md §5): un reintento tras perder la
// respuesta no puede crear otra venta con otro consecutivo DIAN.
describe('completeSale idempotente por saleId', () => {
  const nextNumber = (raw: DatabaseSync) =>
    (
      raw.prepare('SELECT next_number FROM numbering_cursor').get() as {
        next_number: number;
      }
    ).next_number;

  it('un reintento con el mismo saleId devuelve la venta sin escribir nada', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    const input = buyWater('2', '5000');
    const first = await completeSale(db, ctx, input);
    const again = await completeSale(db, ctx, input);

    expect(first.replayed).toBe(false);
    expect(first.saleId).toBe(input.saleId);
    expect(again).toEqual({ ...first, replayed: true });
    expect(count(raw, 'sale')).toBe(1);
    expect(count(raw, 'sale_line')).toBe(1);
    expect(count(raw, 'sale_payment')).toBe(1);
    expect(count(raw, 'outbox')).toBe(1);
    expect(nextNumber(raw)).toBe(2);
    // La venta siguiente toma el consecutivo que sigue, sin hueco.
    expect((await completeSale(db, ctx, buyWater())).documentNumber).toBe(
      'CJ12',
    );
  });

  it('dos llamadas simultáneas con el mismo saleId dejan una sola venta', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    const input = buyWater();
    const results = await Promise.all([
      completeSale(db, ctx, input),
      completeSale(db, ctx, input),
    ]);

    expect(results.map((r) => r.replayed).sort()).toEqual([false, true]);
    expect(new Set(results.map((r) => r.documentNumber))).toEqual(
      new Set(['CJ11']),
    );
    expect(count(raw, 'sale')).toBe(1);
    expect(count(raw, 'outbox')).toBe(1);
  });

  it('cantidades y valor recibido equivalentes cuentan como el mismo pedido', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    const input = buyWater('2');
    const first = await completeSale(db, ctx, input);
    const again = await completeSale(db, ctx, {
      ...input,
      lines: [{ variantId: WATER, quantity: '2.000' }],
      // Sin valor recibido se tomó el total exacto.
      payment: { paymentMethodId: CASH, tendered: '4000.00' },
    });

    expect(again).toEqual({ ...first, replayed: true });
    expect(count(raw, 'sale')).toBe(1);
  });

  it.each<[string, (input: CompleteSaleInput) => CompleteSaleInput]>([
    [
      'otra cantidad',
      (i) => ({ ...i, lines: [{ variantId: WATER, quantity: '3' }] }),
    ],
    [
      'una cantidad que difiere solo en el cuarto decimal',
      (i) => ({ ...i, lines: [{ variantId: WATER, quantity: '2.0001' }] }),
    ],
    [
      'otra línea más',
      (i) => ({
        ...i,
        lines: [...i.lines, { variantId: WATER, quantity: '1' }],
      }),
    ],
    [
      'otro valor recibido',
      (i) => ({ ...i, payment: { paymentMethodId: CASH, tendered: '10000' } }),
    ],
    [
      'otro medio de pago',
      (i) => ({ ...i, payment: { paymentMethodId: CARD } }),
    ],
    [
      'otro cajero',
      (i) => ({ ...i, cashierId: '0193a3e0-0000-7000-8000-00000000c0b1' }),
    ],
  ])(
    'el mismo saleId con %s falla con SALE_ID_CONFLICT y no escribe nada',
    async (_name, change) => {
      const { db, raw } = openNodeLocalDatabase();
      enroll(raw);
      const input = buyWater('2', '5000');
      await completeSale(db, ctx, input);

      await expect(completeSale(db, ctx, change(input))).rejects.toMatchObject({
        code: 'SALE_ID_CONFLICT',
      });
      expect(count(raw, 'sale')).toBe(1);
      expect(count(raw, 'outbox')).toBe(1);
      expect(nextNumber(raw)).toBe(2);
    },
  );

  it('las mismas líneas en otro orden no son el mismo pedido', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    const input: CompleteSaleInput = {
      ...buyWater('1', '20000'),
      lines: [
        { variantId: WATER, quantity: '1.125' },
        { variantId: WATER, quantity: '2' },
      ],
    };
    await completeSale(db, ctx, input);

    await expect(
      completeSale(db, ctx, { ...input, lines: [...input.lines].reverse() }),
    ).rejects.toMatchObject({ code: 'SALE_ID_CONFLICT' });
    // Con decimales de más en la cantidad, sigue siendo la misma línea.
    await expect(
      completeSale(db, ctx, {
        ...input,
        lines: [
          { variantId: WATER, quantity: '1.1250' },
          { variantId: WATER, quantity: '2.0000' },
        ],
      }),
    ).resolves.toMatchObject({ replayed: true });
    expect(count(raw, 'sale')).toBe(1);
    expect(nextNumber(raw)).toBe(2);
  });

  it('el reintento devuelve la venta aunque el reloj ya no permita vender', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    const input = buyWater();
    const first = await completeSale(db, ctx, input);
    raw
      .prepare('UPDATE sync_state SET clock_skew_ms = ? WHERE id = 1')
      .run(60 * 60 * 1000);

    await expect(completeSale(db, ctx, buyWater())).rejects.toMatchObject({
      code: 'CLOCK_SKEW',
    });
    expect(await completeSale(db, ctx, input)).toEqual({
      ...first,
      replayed: true,
    });
  });

  it('el reintento devuelve la venta aunque la base quedó marcada como copia vieja', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    const input = buyWater();
    const first = await completeSale(db, ctx, input);
    raw
      .prepare('UPDATE sync_state SET stale_since = ? WHERE id = 1')
      .run('2026-12-01T16:00:00.000Z');

    await expect(completeSale(db, ctx, buyWater())).rejects.toMatchObject({
      code: 'STALE_LOCAL_DATA',
    });
    expect(await completeSale(db, ctx, input)).toEqual({
      ...first,
      replayed: true,
    });
    expect(count(raw, 'sale')).toBe(1);
  });

  it('el reintento devuelve la venta aunque el cajero ya no pueda vender', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    const input = buyWater();
    const first = await completeSale(db, ctx, input);
    raw.prepare('UPDATE pos_user SET active = 0 WHERE id = ?').run(CASHIER);

    await expect(completeSale(db, ctx, buyWater())).rejects.toMatchObject({
      code: 'CASHIER_NOT_ALLOWED',
    });
    expect(await completeSale(db, ctx, input)).toEqual({
      ...first,
      replayed: true,
    });
  });

  it('omitir el valor recibido no es el mismo pedido si antes se dio con cambio', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    const input = buyWater('1', '5000');
    await completeSale(db, ctx, input);

    await expect(
      completeSale(db, ctx, {
        ...input,
        payment: { paymentMethodId: CASH },
      }),
    ).rejects.toMatchObject({ code: 'SALE_ID_CONFLICT' });
    expect(count(raw, 'sale')).toBe(1);
  });

  it.each([
    ['un UUID v4', '0193a3e0-0000-4000-8000-00000000c0ff'],
    ['un texto', 'venta-1'],
    ['vacío', ''],
  ])(
    'un saleId que es %s se rechaza sin escribir nada',
    async (_name, saleId) => {
      const { db, raw } = openNodeLocalDatabase();
      enroll(raw);
      await expect(
        completeSale(db, ctx, { ...buyWater(), saleId }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      expect(count(raw, 'sale')).toBe(0);
      expect(nextNumber(raw)).toBe(1);
    },
  );

  it('findCompletedSale dice si un cobro en el aire se confirmó', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    const input = buyWater('2', '5000');
    const sale = await completeSale(db, ctx, input);

    expect({
      ...(await findCompletedSale(db, input.saleId)),
      replayed: false,
    }).toEqual(sale);
    expect(await findCompletedSale(db, newId())).toBeNull();
    expect(await findCompletedSale(db, 'no-es-un-id')).toBeNull();
    expect(count(raw, 'sale')).toBe(1);
  });
});
