// Escaneo contra SQLite real (node:sqlite) con las migraciones locales del
// disco. Sin red: nada de esto llama al servidor (regla 1). Los códigos son
// reales o tienen su dígito de control GS1 correcto.
import type { DatabaseSync } from 'node:sqlite';
import {
  openNodeLocalDatabase,
  seedPosUser,
} from '@mt-pos/pos-local-db/testing';
import { SYSTEM_ROLES } from '@mt-pos/shared-authz';
import { newId } from '@mt-pos/shared-domain';
import { completeSale } from './complete-sale';
import { ScanError, resolveScan, type ScanErrorCode } from './resolve-scan';

const TERMINAL = '0193a3e0-0000-7000-8000-00000000f001';
const BRANCH = '0193a3e0-0000-7000-8000-00000000f002';
const WAREHOUSE = '0193a3e0-0000-7000-8000-00000000f003';
const CASH = '0193a3e0-0000-7000-8000-00000000f004';
const CASHIER = '0193a3e0-0000-7000-8000-00000000f005';

const ARROZ = '0193a3e0-0000-7000-8000-00000000f010';
const GALLETA = '0193a3e0-0000-7000-8000-00000000f011';
const ATUN = '0193a3e0-0000-7000-8000-00000000f012';
const TOMATE = '0193a3e0-0000-7000-8000-00000000f013';
const QUESO = '0193a3e0-0000-7000-8000-00000000f014';
const RETIRADO = '0193a3e0-0000-7000-8000-00000000f015';

function seed(raw: DatabaseSync): void {
  const variant = raw.prepare(
    'INSERT INTO catalog_variant (id, sku, name, price, active) VALUES (?, ?, ?, ?, ?)',
  );
  variant.run(ARROZ, 'ARROZ-500', 'Arroz 500 g', '2500.00', 1);
  variant.run(GALLETA, 'GALLETA', 'Galletas', '1200.00', 1);
  variant.run(ATUN, 'ATUN-170', 'Atún 170 g', '6500.00', 1);
  // Pesables: precio por kilo.
  variant.run(TOMATE, 'TOMATE-KG', 'Tomate chonto', '4980.00', 1);
  variant.run(QUESO, 'QUESO-KG', 'Queso campesino', '34000.00', 1);
  variant.run(RETIRADO, 'RETIRADO', 'Producto retirado', '1000.00', 0);

  const barcode = raw.prepare(
    `INSERT INTO barcode (id, variant_id, code, kind, pack_quantity, plu, active)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  let n = 0;
  const id = () =>
    `0193a3e0-0000-7000-8000-0000000fe${String(++n).padStart(3, '0')}`;
  // EAN-13 con prefijo de Colombia; su empaque x6 como GTIN-14.
  barcode.run(id(), ARROZ, '7702004003508', 'EAN13', '1.0000', null, 1);
  barcode.run(id(), ARROZ, '17702004003505', 'INTERNAL', '6.0000', null, 1);
  // EAN-8 y un UPC-A guardado como EAN-13 (0 delante).
  barcode.run(id(), GALLETA, '96385074', 'EAN8', '1.0000', null, 1);
  barcode.run(id(), ATUN, '0036000291452', 'UPC', '1.0000', null, 1);
  // PLU de báscula.
  barcode.run(id(), TOMATE, '01234', 'SCALE_PLU', '1.0000', 1234, 1);
  barcode.run(id(), QUESO, '05670', 'SCALE_PLU', '1.0000', 5670, 1);
  // Un código borrado y uno de un producto inactivo.
  barcode.run(id(), ARROZ, '4006381333931', 'EAN13', '1.0000', null, 0);
  barcode.run(id(), RETIRADO, '7701234567897', 'EAN13', '1.0000', null, 1);
}

function setup() {
  const { db, raw } = openNodeLocalDatabase();
  seed(raw);
  return { db, raw };
}

async function scanError(
  run: Promise<unknown>,
): Promise<ScanErrorCode | 'NO_ERROR'> {
  try {
    await run;
    return 'NO_ERROR';
  } catch (error) {
    if (error instanceof ScanError) return error.code;
    throw error;
  }
}

describe('resolveScan: códigos de producto', () => {
  it('EAN-13: una unidad', async () => {
    const { db } = setup();
    expect(await resolveScan(db, '7702004003508')).toEqual({
      variantId: ARROZ,
      quantity: '1',
      source: 'BARCODE',
      code: '7702004003508',
    });
  });

  it('el empaque multiplica por su cantidad', async () => {
    const { db } = setup();
    expect(await resolveScan(db, '17702004003505')).toMatchObject({
      variantId: ARROZ,
      quantity: '6',
    });
  });

  it('EAN-8', async () => {
    const { db } = setup();
    expect(await resolveScan(db, '96385074')).toMatchObject({
      variantId: GALLETA,
      quantity: '1',
    });
  });

  it('UPC-A de 12 dígitos encuentra el código guardado como EAN-13', async () => {
    const { db } = setup();
    expect(await resolveScan(db, '036000291452')).toMatchObject({
      variantId: ATUN,
    });
    expect(await resolveScan(db, '0036000291452')).toMatchObject({
      variantId: ATUN,
    });
  });

  it('quita el Enter y los espacios que deja el lector', async () => {
    const { db } = setup();
    expect(await resolveScan(db, ' 7702004003508\r\n')).toMatchObject({
      variantId: ARROZ,
      code: '7702004003508',
    });
  });
});

describe('resolveScan: etiquetas de báscula', () => {
  it('formato por defecto: peso en gramos → kilos', async () => {
    const { db } = setup();
    // 2 0 01234 01250 8 → tomate, 1.250 g.
    expect(await resolveScan(db, '2001234012508')).toEqual({
      variantId: TOMATE,
      quantity: '1.25',
      source: 'SCALE_WEIGHT',
      code: '2001234012508',
    });
  });

  it('formato de precio de la sucursal: la cantidad vale el precio impreso', async () => {
    const { db, raw } = setup();
    raw
      .prepare(
        `INSERT INTO scale_label_format (id, prefix, plu_length, value_length, value_kind, active)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run('0193a3e0-0000-7000-8000-00000000fa01', '28', 5, 5, 'PRICE', 1);
    // 28 05670 00850 3 → queso, $850 a $34.000/kg = 0,025 kg.
    expect(await resolveScan(db, '2805670008503')).toEqual({
      variantId: QUESO,
      quantity: '0.025',
      source: 'SCALE_PRICE',
      code: '2805670008503',
      labelPrice: '850.00',
    });
    // $12.350 / $34.000 = 0,36323… → 0,3632 kg (4 decimales).
    expect(await resolveScan(db, '2805670123503')).toMatchObject({
      quantity: '0.3632',
      labelPrice: '12350.00',
    });
    // $5.000 / $34.000 = 0,147058… → 0,1470 kg = $4.998, nunca 0,1471 kg,
    // que costaría $5.001,40: más que el precio impreso.
    expect(await resolveScan(db, '2805670050007')).toMatchObject({
      quantity: '0.147',
      labelPrice: '5000.00',
    });
  });

  it('con formatos configurados, el de por defecto ya no aplica', async () => {
    const { db, raw } = setup();
    raw
      .prepare(
        `INSERT INTO scale_label_format (id, prefix, plu_length, value_length, value_kind, active)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run('0193a3e0-0000-7000-8000-00000000fa01', '28', 5, 5, 'PRICE', 0);
    expect(await scanError(resolveScan(db, '2001234012508'))).toBe(
      'UNKNOWN_BARCODE',
    );
  });

  it('tras cambiar de sucursal no lee etiquetas hasta recibir sus formatos', async () => {
    const { db, raw } = setup();
    // La caja borró los formatos de la sucursal anterior: sin la marca usaría
    // el de por defecto (peso), y una etiqueta de precio se leería como peso.
    raw
      .prepare(
        "INSERT INTO sync_state (id, terminal_id, scale_formats_pending_since) VALUES (1, ?, '2026-12-19T15:00:00.000Z')",
      )
      .run(TERMINAL);
    expect(await scanError(resolveScan(db, '2001234012508'))).toBe(
      'SCALE_FORMATS_PENDING',
    );
    // Los códigos registrados siguen funcionando.
    expect(await resolveScan(db, '7702004003508')).toMatchObject({
      variantId: ARROZ,
      quantity: '1',
    });
    expect(await scanError(resolveScan(db, '96385081'))).toBe(
      'UNKNOWN_BARCODE',
    );
    // Un código interno alfanumérico de 13 caracteres no es una etiqueta.
    expect(await scanError(resolveScan(db, 'ABC1234567890'))).toBe(
      'UNKNOWN_BARCODE',
    );
    // Terminada la recarga, vuelve a leerlas.
    raw
      .prepare('UPDATE sync_state SET scale_formats_pending_since = NULL')
      .run();
    expect(await resolveScan(db, '2001234012508')).toMatchObject({
      variantId: TOMATE,
      quantity: '1.25',
    });
  });

  it('un PLU repetido en dos productos no adivina cuál vender', async () => {
    const { db, raw } = setup();
    raw
      .prepare(
        `INSERT INTO barcode (id, variant_id, code, kind, pack_quantity, plu, active)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        '0193a3e0-0000-7000-8000-00000000fc01',
        QUESO,
        '1234',
        'SCALE_PLU',
        '1.0000',
        1234,
        1,
      );
    expect(await scanError(resolveScan(db, '2001234012508'))).toBe(
      'DUPLICATE_PLU',
    );
  });

  it('PLU sin registrar y etiqueta sin peso', async () => {
    const { db } = setup();
    expect(await scanError(resolveScan(db, '2009999005001'))).toBe(
      'UNKNOWN_PLU',
    );
    expect(await scanError(resolveScan(db, '2001234000000'))).toBe(
      'INVALID_SCALE_VALUE',
    );
  });
});

describe('resolveScan: errores claros, sin red', () => {
  it.each<[string, string, ScanErrorCode]>([
    ['vacío', '  \r\n', 'EMPTY_CODE'],
    ['dígito de control mal leído', '7702004003518', 'INVALID_CHECK_DIGIT'],
    ['etiqueta mal leída', '2001234012509', 'INVALID_CHECK_DIGIT'],
    [
      'código válido que no está registrado',
      '5901234123457',
      'UNKNOWN_BARCODE',
    ],
    ['código interno desconocido', 'XYZ-1', 'UNKNOWN_BARCODE'],
    ['código borrado', '4006381333931', 'UNKNOWN_BARCODE'],
    ['producto inactivo', '7701234567897', 'PRODUCT_INACTIVE'],
    // Un PLU tecleado no vende un kilo: solo vale dentro de una etiqueta.
    ['PLU suelto', '01234', 'UNKNOWN_BARCODE'],
  ])('%s', async (_name, code, expected) => {
    const { db } = setup();
    expect(await scanError(resolveScan(db, code))).toBe(expected);
  });
});

describe('escanear y vender', () => {
  it('la venta lleva las cantidades del escaneo', async () => {
    const { db, raw } = setup();
    raw
      .prepare(
        'INSERT INTO terminal_config (id, terminal_id, branch_id, warehouse_id) VALUES (1, ?, ?, ?)',
      )
      .run(TERMINAL, BRANCH, WAREHOUSE);
    raw
      .prepare(
        "INSERT INTO sync_state (id, terminal_id, online, clock_skew_ms, initial_pull_at) VALUES (1, ?, 1, 0, '2026-12-01T00:00:00.000Z')",
      )
      .run(TERMINAL);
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
        `INSERT INTO numbering_cursor (numbering_range_id, document_type, prefix, range_to, next_number, valid_to)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        '0193a3e0-0000-7000-8000-00000000fb01',
        'POS_EQUIVALENT',
        'CJ1',
        100,
        1,
        '2027-12-31',
      );

    const scans = await Promise.all(
      ['17702004003505', '2001234012508'].map((c) => resolveScan(db, c)),
    );
    const sale = await completeSale(
      db,
      { terminalId: TERMINAL, now: () => new Date('2026-12-14T15:00:00Z') },
      {
        saleId: newId(),
        cashierId: CASHIER,
        lines: scans.map((s) => ({
          variantId: s.variantId,
          quantity: s.quantity,
        })),
        payment: { paymentMethodId: CASH },
      },
    );
    // 6 × 2.500 + 1,25 × 4.980 = 15.000 + 6.225.
    expect(sale.total).toBe('21225.00');
    expect(
      raw
        .prepare(
          'SELECT variant_id, quantity, total FROM sale_line ORDER BY line_number',
        )
        .all(),
    ).toEqual([
      { variant_id: ARROZ, quantity: '6', total: '15000.00' },
      { variant_id: TOMATE, quantity: '1.25', total: '6225.00' },
    ]);
  });
});
