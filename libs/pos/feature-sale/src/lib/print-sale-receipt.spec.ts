// Tiquete del cobro (docs/specs/hardware.md §7) contra SQLite real, con la
// cola y la plantilla reales; solo la impresora es de mentira.
import type { DatabaseSync } from 'node:sqlite';
import {
  openNodeLocalDatabase,
  seedPosUser,
} from '@mt-pos/pos-local-db/testing';
import {
  PRINT_GIVE_UP_MS,
  PrintQueue,
  PrinterError,
  type PrinterErrorKind,
} from '@mt-pos/pos-hardware';
import { decodeEscPos } from '@mt-pos/pos-hardware/testing';
import type { LocalDatabase } from '@mt-pos/pos-sync';
import { SYSTEM_ROLES } from '@mt-pos/shared-authz';
import { newId } from '@mt-pos/shared-domain';
import { completeSale, type CompleteSaleInput } from './complete-sale';
import {
  printSaleReceipt,
  reprintSaleReceipt,
  type PrintReceiptContext,
} from './print-sale-receipt';

const TERMINAL = newId();
const [RICE, SOAP, COFFEE, BAG, SODA] = [1, 2, 3, 4, 5].map(() => newId());
const [CASH, CARD, ANA, BETO, SUPER] = [1, 2, 3, 4, 5].map(() => newId());
const [VAT, INC, BAG_TAX] = [1, 2, 3].map(() => newId());
const [VAT19, VAT5, INC8, BAG66] = [1, 2, 3, 4].map(() => newId());
const START = Date.parse('2026-12-30T15:24:00.000Z');

function seed(raw: DatabaseSync) {
  const run = (sql: string, ...params: (string | number | null)[]) =>
    raw.prepare(sql).run(...params);
  run(
    'INSERT INTO terminal_config (id, terminal_id, branch_id, warehouse_id) VALUES (1, ?, ?, ?)',
    TERMINAL,
    newId(),
    newId(),
  );
  run(
    `INSERT INTO sync_state (id, terminal_id, online, clock_skew_ms, initial_pull_at)
     VALUES (1, ?, 1, 0, '2026-12-01T00:00:00.000Z')`,
    TERMINAL,
  );
  run(
    `INSERT INTO numbering_cursor (numbering_range_id, document_type, prefix, range_to, next_number, valid_to)
     VALUES (?, 'POS_EQUIVALENT', 'CJ', 5000, 127, '2027-12-31')`,
    newId(),
  );
  const variant = 'INSERT INTO catalog_variant VALUES (?, ?, ?, ?, ?, 1)';
  run(variant, RICE, 'ARROZ', 'Arroz 500 g', '2600.00', 1);
  run(variant, SOAP, 'JABON', 'Jabón de loza', '5950.00', 1);
  run(variant, COFFEE, 'CAFE', 'Café molido a granel', '20000.00', 0);
  run(variant, BAG, 'BOLSA', 'Bolsa plástica', '100.00', 1);
  run(variant, SODA, 'JUGO', 'Jugo preparado', '3333.00', 1);
  const rate = `INSERT INTO tax_rate (id, tax_id, tax_code, kind, dian_tax_code,
      name, calculation, rate, amount_per_unit, unit_basis, valid_from)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '2020-01-01T05:00:00.000Z')`;
  run(
    rate,
    VAT19,
    VAT,
    'IVA',
    'VAT',
    '01',
    'IVA 19 %',
    'PERCENT',
    '19.0000',
    null,
    null,
  );
  run(
    rate,
    VAT5,
    VAT,
    'IVA',
    'VAT',
    '01',
    'IVA 5 %',
    'PERCENT',
    '5.0000',
    null,
    null,
  );
  run(
    rate,
    INC8,
    INC,
    'INC',
    'CONSUMPTION',
    '04',
    'INC 8 %',
    'PERCENT',
    '8.0000',
    null,
    null,
  );
  run(
    rate,
    BAG66,
    BAG_TAX,
    'INC_BOLSA',
    'CONSUMPTION',
    '22',
    'INC bolsas',
    'PER_UNIT',
    null,
    '66.0000',
    'UNIT',
  );
  for (const [v, t, r] of [
    [SOAP, VAT, VAT19],
    [COFFEE, VAT, VAT5],
    [SODA, INC, INC8],
    [BAG, BAG_TAX, BAG66],
  ]) {
    run('INSERT INTO variant_tax VALUES (?, ?, ?)', v, t, r);
  }
  const method =
    'INSERT INTO payment_method (id, code, name, type, allows_change) VALUES (?, ?, ?, ?, ?)';
  run(method, CASH, 'CASH', 'Efectivo', 'CASH', 1);
  run(method, CARD, 'CARD', 'Tarjeta', 'CARD', 0);
  for (const [id, name, rules] of [
    [ANA, 'Ana Pérez', SYSTEM_ROLES.cajero],
    [BETO, 'Beto', SYSTEM_ROLES.cajero],
    [SUPER, 'Sara', SYSTEM_ROLES.supervisor],
  ] as const) {
    seedPosUser(raw, { id, name, rules });
  }
  addPrinter(raw, 'caja');
}

function addPrinter(raw: DatabaseSync, id: string, profile = 'generic-58mm') {
  raw
    .prepare(
      `INSERT INTO printer (id, name, profile_id, connection_kind, address, port,
         is_receipt, opens_drawer, updated_at)
       VALUES (?, ?, ?, 'network', '192.168.1.50', 9100, 1, 0, '2026-12-01T00:00:00.000Z')`,
    )
    .run(id, id, profile);
}

function setup() {
  const { db: inner, raw } = openNodeLocalDatabase();
  seed(raw);
  const clock = { ms: START };
  const papers: string[] = [];
  const state: {
    failure: PrinterErrorKind | null;
    hang: boolean;
  } = { failure: null, hang: false };
  const timers = new Set<() => void>();
  const errors: unknown[] = [];
  let active = 0;
  const db: LocalDatabase = {
    transaction: async (work, options) => {
      active++;
      try {
        return await inner.transaction(work, options);
      } finally {
        active--;
      }
    },
  };
  const now = () => new Date(clock.ms);
  const createQueue = () =>
    new PrintQueue({
      db,
      now,
      hardware: {
        print: async (_, bytes) => {
          if (state.hang) await new Promise(() => undefined);
          if (state.failure) throw new PrinterError(state.failure, 'prueba');
          papers.push(decodeEscPos(bytes, { width: 32 }).lines.join('\n'));
        },
      },
      schedule: (run) => {
        timers.add(run);
        return { cancel: () => timers.delete(run) };
      },
    });
  let queue = createQueue();
  const ctx: PrintReceiptContext = {
    db,
    now,
    queue: { enqueueReceipt: (request) => queue.enqueueReceipt(request) },
    onError: (error) => errors.push(error),
  };
  const settle = async () => {
    for (let quiet = 0; quiet < 5; quiet = active ? 0 : quiet + 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  return {
    db,
    raw,
    clock,
    papers,
    state,
    errors,
    ctx,
    settle,
    queue: () => queue,
    /** La caja se cierra y vuelve a abrir sobre la misma base. */
    restart: async () => {
      queue = createQueue();
      await queue.start();
      await settle();
    },
    /** Pasa el plazo de la cola y corre los reintentos pendientes. */
    expire: async () => {
      clock.ms += PRINT_GIVE_UP_MS + 1000;
      for (const run of [...timers]) {
        timers.delete(run);
        run();
      }
      await settle();
    },
    sell: (input: Partial<CompleteSaleInput> = {}) =>
      completeSale(
        db,
        { terminalId: TERMINAL, now },
        {
          saleId: newId(),
          cashierId: ANA,
          lines: [
            { variantId: RICE, quantity: '2' },
            { variantId: SOAP, quantity: '1' },
            { variantId: COFFEE, quantity: '0.75' },
          ],
          payment: { paymentMethodId: CASH, tendered: '30000' },
          ...input,
        },
      ),
    print: async (saleId: string) => {
      const status = await printSaleReceipt(ctx, saleId);
      await settle();
      return status;
    },
    reprint: async (saleId: string, userId = ANA) => {
      const status = await reprintSaleReceipt(ctx, { saleId, userId });
      await settle();
      return status;
    },
    log: () =>
      raw
        .prepare(
          'SELECT is_copy, outcome, requested_by FROM receipt_print ORDER BY rowid',
        )
        .all(),
  };
}

async function started() {
  const t = setup();
  await t.queue().start();
  return t;
}

/** Líneas centradas en 58 mm, como las muestra el decodificador. */
const centered = (...lines: string[]) =>
  lines.map((l) => ' '.repeat(Math.floor((32 - l.length) / 2)) + l).join('\n');

const TICKET = `${centered('TIQUETE DE PRUEBA - Sin validez', 'ante la DIAN')}
Número: CJ127
Fecha: 30/12/2026 10:24 a. m.
Cajero: Ana Pérez
--------------------------------
Arroz 500 g
  2 x 2.600                5.200
Jabón de loza
  1 x 5.950                5.950
Café molido a granel
  0,75 x 20.000 + imp.    15.750
--------------------------------
Subtotal sin impuestos    25.200
IVA 19 %                     950
IVA 5 %                      750
TOTAL                   $ 26.900
--------------------------------
Efectivo                  26.900
Recibido                  30.000
Cambio                     3.100
--------------------------------
${centered('TIQUETE DE PRUEBA', 'Sin validez ante la DIAN')}`;

describe('tiquete del cobro', () => {
  it('imprime el original desde lo guardado, sin CUDE ni QR', async () => {
    const t = await started();
    const { saleId } = await t.sell();
    expect(await t.print(saleId)).toBe('QUEUED');
    expect(t.papers.map((p) => p.trimEnd())).toEqual([TICKET]);
    expect(t.log()).toEqual([
      { is_copy: 0, outcome: 'PRINTED', requested_by: ANA },
    ]);
    expect(t.raw.prepare('SELECT label FROM print_job').all()).toEqual([
      { label: 'CJ127' },
    ]);
  });

  it('la copia dice lo mismo aunque cambien el cajero, el pago, el producto y la tarifa', async () => {
    const t = await started();
    const { saleId } = await t.sell();
    await t.print(saleId);
    t.raw.exec(`UPDATE pos_user SET name = 'Otro';
      UPDATE payment_method SET name = 'Otro', allows_change = 0;
      UPDATE catalog_variant SET name = 'Otro', price = '1.00', price_includes_tax = 1;
      UPDATE tax_rate SET name = 'Otro', rate = '1.0000';`);
    t.clock.ms = Date.parse('2027-03-01T05:05:00.000Z');
    expect(await t.reprint(saleId)).toBe('QUEUED');
    const mark = centered('*** COPIA ***', 'Impresa: 01/03/2027 12:05 a. m.');
    expect(t.papers[1].trimEnd()).toBe(`${mark}\n${TICKET}\n${mark}`);
    expect(t.log()).toMatchObject([{ is_copy: 0 }, { is_copy: 1 }]);
    // La copia no toca la venta: ni consecutivo ni evento.
    expect(t.raw.prepare('SELECT COUNT(*) AS n FROM outbox').get()).toEqual({
      n: 1,
    });
  });

  it('muestra los datos del comercio cuando la venta los guardó', async () => {
    const t = await started();
    const { saleId } = await t.sell();
    // Hasta la entrega 2, completeSale los deja vacíos.
    t.raw.exec(`DROP TRIGGER sale_receipt_no_update;
      UPDATE sale_receipt SET legal_name = 'Comercial Pérez SAS',
        trade_name = 'Minimercado La Esquina', nit = '900123456', nit_dv = '7',
        branch_name = 'Sucursal Centro', branch_address = 'Calle 10 # 5-20'`);
    await t.print(saleId);
    expect(t.papers[0].trimEnd()).toBe(
      `${centered('Minimercado La Esquina', 'Comercial Pérez SAS', 'NIT 900.123.456-7', 'Sucursal Centro', 'Calle 10 # 5-20')}\n${TICKET}`,
    );
  });

  it('los renglones suman el total con IVA, INC, bolsas y centavos', async () => {
    const t = await started();
    const sale = await t.sell({
      lines: [
        { variantId: SODA, quantity: '3' },
        { variantId: SOAP, quantity: '1' },
        { variantId: SOAP, quantity: '2' },
        { variantId: BAG, quantity: '2' },
        { variantId: COFFEE, quantity: '0.333' },
      ],
      payment: { paymentMethodId: CARD },
    });
    await t.print(sale.saleId);
    const block = t.papers[0]
      .split(/-{32}\n/)[2]
      .trim()
      .split('\n');
    const cents = block.map((row) => {
      const value = /([\d.]+),(\d\d)$/.exec(row);
      return Number(value?.[1].replaceAll('.', '')) * 100 + Number(value?.[2]);
    });
    expect(block.map((row) => row.replace(/\s{2,}.*| [\d.,]+$/, ''))).toEqual([
      'Subtotal sin impuestos',
      'INC 8 %',
      'INC bolsas',
      'IVA 19 %',
      'IVA 5 %',
      'TOTAL',
    ]);
    const total = cents.pop();
    expect(cents.reduce((a, b) => a + b, 0)).toBe(total);
    expect(total).toBe(Math.round(Number(sale.total) * 100));
    // La tarjeta no admite cambio: ni «Recibido» ni «Cambio».
    expect(t.papers[0]).toContain('Tarjeta');
    expect(t.papers[0]).not.toMatch(/Recibido|Cambio/);
  });

  it('tarifas con el mismo nombre o sin él muestran su valor; el exento sale en 0', async () => {
    const t = await started();
    t.raw.exec(`UPDATE tax_rate SET name = 'IVA' WHERE tax_code = 'IVA';
      UPDATE tax_rate SET name = ' ' WHERE tax_code = 'INC_BOLSA';
      UPDATE tax_rate SET rate = '0.0000' WHERE name = 'INC 8 %';
      UPDATE tax_rate SET name = 'Exento' WHERE name = 'INC 8 %';`);
    // Otra tarifa por unidad del mismo impuesto, con precio sin impuestos.
    const other = newId();
    t.raw.exec(`INSERT INTO tax_rate (id, tax_id, tax_code, kind, dian_tax_code,
        name, calculation, amount_per_unit, unit_basis, valid_from)
      SELECT '${other}', tax_id, tax_code, kind, dian_tax_code, name, calculation,
        '40.0000', unit_basis, valid_from FROM tax_rate WHERE id = '${BAG66}';
      UPDATE variant_tax SET tax_id = '${BAG_TAX}', rate_id = '${other}'
        WHERE variant_id = '${COFFEE}';`);
    const { saleId } = await t.sell({
      lines: [SOAP, SODA, BAG, COFFEE].map((variantId) => ({
        variantId,
        quantity: '1',
      })),
      payment: { paymentMethodId: CARD },
    });
    t.raw
      .prepare('INSERT INTO variant_tax VALUES (?, ?, ?)')
      .run(RICE, VAT, VAT5);
    await t.print(saleId);
    expect(t.papers[0]).toMatch(/Exento +0\n/);
    expect(t.papers[0]).toMatch(/INC_BOLSA \$ 66 c\/u +66\n/);
    expect(t.papers[0]).toMatch(/INC_BOLSA \$ 40 c\/u +40\n/);
    expect(t.papers[0]).toContain('1 x 20.000 + imp.');
    expect(t.papers[0]).toMatch(/1 x 3\.333 +3\.333/);
    const mixed = await t.sell({
      lines: [SOAP, RICE].map((variantId) => ({ variantId, quantity: '1' })),
      payment: { paymentMethodId: CARD },
    });
    await t.print(mixed.saleId);
    expect(t.papers[1]).toMatch(/IVA 19 % .*\nIVA 5 % /);
  });

  it('una venta anterior a la migración 20 se imprime con lo que tiene', async () => {
    const t = await started();
    const { saleId } = await t.sell();
    t.raw
      .exec(`DROP TRIGGER sale_receipt_no_delete; DROP TRIGGER sale_line_no_update;
      DROP TRIGGER sale_line_tax_no_update; DROP TRIGGER sale_payment_no_update;
      DELETE FROM sale_receipt; UPDATE sale_line SET price_includes_tax = NULL;
      UPDATE sale_line_tax SET tax_name = NULL;
      UPDATE sale_payment SET method_name = NULL, method_allows_change = NULL`);
    expect(await t.print(saleId)).toBe('QUEUED');
    expect(t.papers[0]).toContain('IVA 19 %');
    expect(t.papers[0]).toMatch(/Pago +26\.900/);
    expect(t.papers[0]).not.toMatch(/Cajero|null|Recibido/);
  });
});

describe('original o copia', () => {
  it('replayed: no repite un original que ya salió', async () => {
    const t = await started();
    const input = { saleId: newId() };
    await t.sell(input);
    await t.print(input.saleId);
    expect((await t.sell(input)).replayed).toBe(true);
    expect(await t.print(input.saleId)).toBe('ALREADY_PRINTED');
    expect(t.papers).toHaveLength(1);
  });

  it('la caja se apaga antes de imprimir: al volver sale el original', async () => {
    const t = await started();
    const { saleId } = await t.sell();
    await t.restart();
    expect(t.papers).toEqual([]);
    expect(await t.print(saleId)).toBe('QUEUED');
    expect(t.papers[0]).not.toContain('COPIA');
  });

  it('la caja se apaga con el trabajo encolado: sale una sola vez', async () => {
    const t = setup(); // Cola sin arrancar: nadie envía.
    const { saleId } = await t.sell();
    expect(await t.print(saleId)).toBe('QUEUED');
    await t.restart();
    expect(await t.print(saleId)).toBe('ALREADY_PRINTED');
    expect(t.papers).toHaveLength(1);
  });

  it('la caja se apaga a mitad del envío: queda dudoso y lo siguiente es copia', async () => {
    const t = await started();
    const { saleId } = await t.sell();
    t.state.hang = true;
    await t.print(saleId);
    t.state.hang = false;
    await t.restart();
    expect(t.log()).toMatchObject([{ is_copy: 0, outcome: 'UNCERTAIN' }]);
    expect(await t.reprint(saleId)).toBe('ALREADY_QUEUED');
    const [job] = await t.queue().list();
    await t.queue().dismiss(job.id);
    expect(await t.print(saleId)).toBe('ALREADY_PRINTED');
    expect(await t.reprint(saleId)).toBe('QUEUED');
    expect(t.papers[0]).toContain('COPIA');
  });

  it('seguro no salió y se descartó: el siguiente sigue siendo original', async () => {
    const t = await started();
    const { saleId } = await t.sell();
    t.state.failure = 'offline';
    await t.print(saleId);
    await t.expire();
    const [job] = await t.queue().list();
    expect(job).toMatchObject({ status: 'FAILED', errorKind: 'offline' });
    await t.queue().dismiss(job.id);
    t.state.failure = null;
    expect(await t.reprint(saleId)).toBe('QUEUED');
    expect(t.papers[0]).not.toContain('COPIA');
  });

  it('dudoso, reintentado, vencido y descartado: lo siguiente es copia', async () => {
    const t = await started();
    const { saleId } = await t.sell();
    t.state.failure = 'uncertain';
    await t.print(saleId);
    const [job] = await t.queue().list();
    t.state.failure = 'offline';
    await t.queue().retry(job.id);
    await t.settle();
    await t.expire();
    expect(await t.queue().list()).toMatchObject([{ errorKind: 'offline' }]);
    await t.queue().dismiss(job.id);
    t.state.failure = null;
    await t.reprint(saleId);
    expect(t.papers).toHaveLength(1);
    expect(t.papers[0]).toContain('COPIA');
  });

  it('«Imprimir otra vez» un dudoso repite los mismos bytes', async () => {
    const t = await started();
    const { saleId } = await t.sell();
    t.state.failure = 'uncertain';
    await t.print(saleId);
    t.state.failure = null;
    const [job] = await t.queue().list();
    await t.queue().retry(job.id);
    await t.settle();
    expect(t.papers[0].trimEnd()).toBe(TICKET);
    expect(t.log()).toMatchObject([
      { outcome: 'UNCERTAIN' },
      { outcome: 'PRINTED' },
    ]);
  });

  it('pedidos a la vez producen un solo trabajo', async () => {
    const t = setup();
    const { saleId } = await t.sell();
    const statuses = await Promise.all([
      t.print(saleId),
      t.print(saleId),
      t.reprint(saleId),
    ]);
    expect(statuses).toEqual(['QUEUED', 'ALREADY_QUEUED', 'ALREADY_QUEUED']);
  });

  it('un trabajo de una impresora quitada se reemplaza en la actual', async () => {
    const t = await started();
    const { saleId } = await t.sell();
    t.state.failure = 'invalid';
    await t.print(saleId);
    t.raw.exec(
      `UPDATE printer SET deleted_at = '2026-12-30T00:00:00.000Z', is_receipt = 0`,
    );
    expect(await t.reprint(saleId)).toBe('NO_PRINTER');
    expect(await t.queue().list()).toHaveLength(1);
    addPrinter(t.raw, 'nueva', 'generic-80mm');
    t.state.failure = null;
    expect(await t.reprint(saleId)).toBe('QUEUED');
    expect(await t.queue().list()).toEqual([]);
    expect(t.papers[0]).toContain('-'.repeat(48));
    expect(t.papers[0]).not.toContain('COPIA');
  });

  it('encolar por el puente no registra el tiquete de una venta', async () => {
    const t = await started();
    const { saleId } = await t.sell();
    const forged = {
      printerId: 'caja',
      kind: 'RECEIPT' as const,
      bytes: new Uint8Array([65, 10]),
      saleId,
      isCopy: false,
    };
    await t.queue().enqueue(forged);
    await t.settle();
    expect(t.papers).toHaveLength(1);
    expect(t.log()).toEqual([]);
  });
});

describe('la impresión no toca la venta', () => {
  it('cada cajero reimprime lo suyo; el supervisor, todo', async () => {
    const t = await started();
    const { saleId } = await t.sell();
    expect(await t.reprint(saleId, BETO)).toBe('NOT_ALLOWED');
    expect(await t.reprint(saleId, newId())).toBe('NOT_ALLOWED');
    expect(t.papers).toEqual([]);
    expect(await t.reprint(saleId, SUPER)).toBe('QUEUED');
    expect(t.log()).toMatchObject([{ requested_by: SUPER }]);
    t.raw.prepare('UPDATE pos_user SET active = 0 WHERE id = ?').run(ANA);
    expect(await t.reprint(saleId, ANA)).toBe('NOT_ALLOWED');
  });

  it('sin impresora, sin venta o con un fallo de la base: responde y no lanza', async () => {
    const t = await started();
    const { saleId } = await t.sell();
    const before = t.raw.prepare('SELECT * FROM sale').all();
    expect(await t.print(newId())).toBe('UNKNOWN_SALE');
    t.raw.exec('UPDATE printer SET is_receipt = 0');
    expect(await t.print(saleId)).toBe('NO_PRINTER');
    t.raw.exec('UPDATE printer SET is_receipt = 1');
    t.raw.exec(`CREATE TRIGGER lleno BEFORE INSERT ON print_job
      BEGIN SELECT RAISE(ABORT, 'disco lleno'); END`);
    expect(await t.print(saleId)).toBe('FAILED');
    expect(t.errors).toHaveLength(1);
    t.raw.exec('DROP TRIGGER lleno');
    expect(t.raw.prepare('SELECT * FROM sale').all()).toEqual(before);
    expect(await t.print(saleId)).toBe('QUEUED');
  });

  it('un fallo al armar el tiquete deja la venta y la cola como estaban', async () => {
    const t = await started();
    const { saleId } = await t.sell();
    const broken = {
      ...t.ctx,
      texts: {
        get testTitle(): string {
          throw new Error('plantilla rota');
        },
      } as unknown as PrintReceiptContext['texts'],
    };
    expect(await printSaleReceipt(broken, saleId)).toBe('FAILED');
    expect(await t.queue().list()).toEqual([]);
    expect(await t.print(saleId)).toBe('QUEUED');
  });

  it('lo impreso y la copia de la venta no se editan ni se borran', async () => {
    const t = await started();
    const { saleId } = await t.sell();
    await t.print(saleId);
    for (const sql of [
      "UPDATE sale_receipt SET cashier_name = 'x'",
      'DELETE FROM sale_receipt',
      'UPDATE receipt_print SET is_copy = 1',
      'DELETE FROM receipt_print',
    ]) {
      expect(() => t.raw.exec(sql)).toThrow('Hecho inmutable');
    }
  });
});
