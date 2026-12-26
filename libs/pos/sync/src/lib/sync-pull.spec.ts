import type {
  SyncChange,
  SyncPullRequest,
  SyncPullResponse,
} from '@mt-pos/shared-contracts';
import {
  applyPullPage,
  lastPulledVersion,
  pullChanges,
  TerminalMismatchError,
  type SyncPuller,
} from './sync-pull';
import { openTestDatabase } from '../testing/test-database';

const TERMINAL = '0193a5c2-8c2f-7d4b-8e3a-5f6b7c8d9e0f';
const BRANCH = '0193a3e0-0000-7000-8000-00000000b001';
const WAREHOUSE = '0193a3e0-0000-7000-8000-00000000b002';
const VARIANT = '0193a3e0-0000-7000-8000-00000000b005';
const METHOD = '0193a3e0-0000-7000-8000-00000000b006';
const RANGE = '0193a3e0-0000-7000-8000-00000000c001';

const terminal = (version: string): SyncChange => ({
  version,
  entity: 'Terminal',
  entityId: TERMINAL,
  data: { branchId: BRANCH, warehouseId: WAREHOUSE, active: true },
});
const variant = (
  version: string,
  patch: Partial<{ sku: string; price: string; active: boolean }> = {},
  id = VARIANT,
): SyncChange => ({
  version,
  entity: 'ProductVariant',
  entityId: id,
  data: {
    sku: 'AGUA-600',
    name: 'Agua 600 ml',
    price: '2000.00',
    priceIncludesTax: true,
    active: true,
    ...patch,
  },
});
const method = (version: string, active = true): SyncChange => ({
  version,
  entity: 'PaymentMethod',
  entityId: METHOD,
  data: {
    code: 'CASH',
    name: 'Efectivo',
    type: 'CASH',
    allowsChange: true,
    active,
  },
});
const range = (
  version: string,
  patch: Partial<{ rangeTo: number; nextNumber: number; active: boolean }> = {},
): SyncChange => ({
  version,
  entity: 'NumberingRange',
  entityId: RANGE,
  data: {
    documentType: 'POS_EQUIVALENT',
    prefix: 'CJ1',
    rangeFrom: 1,
    rangeTo: 1000,
    nextNumber: 1,
    validFrom: '2026-01-01',
    validTo: '2027-12-31',
    active: true,
    ...patch,
  },
});

const page = (
  toVersion: string,
  changes: SyncChange[],
  hasMore = false,
): SyncPullResponse => ({
  serverTime: '2026-12-11T15:00:00.000Z',
  toVersion,
  hasMore,
  changes,
});

/** Servidor simulado: entrega las páginas en orden y anota lo pedido. */
function fakePuller(pages: SyncPullResponse[]) {
  const requests: SyncPullRequest[] = [];
  const puller: SyncPuller = {
    pull: async (request) => {
      requests.push(request);
      const next = pages.shift();
      if (!next) throw new Error('sin más páginas');
      return next;
    },
  };
  return { puller, requests };
}

function setup() {
  const { db } = openTestDatabase();
  const query = <T extends Record<string, unknown>>(sql: string) =>
    db.transaction((tx) => tx.query<T & Record<string, never>>(sql, []));
  return { db, query };
}

describe('pullChanges', () => {
  it('pide páginas del tamaño indicado (Android) y, sin él, deja el del servidor', async () => {
    const { db } = setup();
    const sized = fakePuller([page('4', [terminal('1')])]);
    await pullChanges(db, sized.puller, TERMINAL, undefined, 100);
    expect(sized.requests.map((r) => r.limit)).toEqual([100]);

    const plain = fakePuller([page('5', [])]);
    await pullChanges(db, plain.puller, TERMINAL);
    expect(plain.requests[0]).not.toHaveProperty('limit');
  });

  it('la carga inicial enrola la caja y guarda la versión', async () => {
    const { db, query } = setup();
    const { puller, requests } = fakePuller([
      page('4', [terminal('1'), variant('2'), method('3')], true),
      page('5', [range('5')]),
    ]);

    const result = await pullChanges(db, puller, TERMINAL);

    expect(result).toEqual({ pages: 2, changes: 4, toVersion: '5' });
    expect(requests.map((r) => r.sinceVersion)).toEqual(['0', '4']);
    expect(requests.every((r) => r.terminalId === TERMINAL)).toBe(true);
    expect(await query('SELECT * FROM terminal_config')).toEqual([
      {
        id: 1,
        terminal_id: TERMINAL,
        branch_id: BRANCH,
        warehouse_id: WAREHOUSE,
      },
    ]);
    expect(
      await query(
        'SELECT sku, price, price_includes_tax, active FROM catalog_variant',
      ),
    ).toEqual([
      { sku: 'AGUA-600', price: '2000.00', price_includes_tax: 1, active: 1 },
    ]);
    expect(
      await query('SELECT code, allows_change, active FROM payment_method'),
    ).toEqual([{ code: 'CASH', allows_change: 1, active: 1 }]);
    expect(
      await query(
        'SELECT prefix, range_to, next_number, valid_from, valid_to, active FROM numbering_cursor',
      ),
    ).toEqual([
      {
        prefix: 'CJ1',
        range_to: 1000,
        next_number: 1,
        valid_from: '2026-01-01',
        valid_to: '2027-12-31',
        active: 1,
      },
    ]);
    expect(await lastPulledVersion(db)).toBe('5');
  });

  it('enrolada a mitad de la carga no queda lista: lo marca la última página, una sola vez', async () => {
    const { db, query } = setup();
    const initialPull = () =>
      query<{ initial_pull_at: string | null }>(
        'SELECT initial_pull_at FROM sync_state',
      );
    // La red se corta después de la página que trae la terminal.
    const cut: SyncPuller = {
      pull: async (request) => {
        if (request.sinceVersion === '0') {
          return page('2', [terminal('1'), variant('2')], true);
        }
        throw new TypeError('fetch failed');
      },
    };
    await expect(pullChanges(db, cut, TERMINAL)).rejects.toThrow();
    expect(await query('SELECT terminal_id FROM terminal_config')).toEqual([
      { terminal_id: TERMINAL },
    ]);
    expect(await initialPull()).toEqual([{ initial_pull_at: null }]);

    await pullChanges(
      db,
      fakePuller([page('5', [range('5')])]).puller,
      TERMINAL,
    );
    expect(await initialPull()).toEqual([
      { initial_pull_at: '2026-12-11T15:00:00.000Z' },
    ]);

    // Una recarga desde 0 (p. ej. otra sucursal) no la quita ni la mueve.
    await pullChanges(
      db,
      fakePuller([{ ...page('6', []), serverTime: '2026-12-12T15:00:00.000Z' }])
        .puller,
      TERMINAL,
    );
    expect(await initialPull()).toEqual([
      { initial_pull_at: '2026-12-11T15:00:00.000Z' },
    ]);
  });

  it('sin su terminal, la última página no marca la descarga', async () => {
    const { db, query } = setup();
    await pullChanges(
      db,
      fakePuller([page('3', [variant('3')])]).puller,
      TERMINAL,
    );
    expect(await query('SELECT initial_pull_at FROM sync_state')).toEqual([
      { initial_pull_at: null },
    ]);
  });

  it('sigue desde la última versión aplicada', async () => {
    const { db } = setup();
    await pullChanges(
      db,
      fakePuller([page('7', [terminal('7')])]).puller,
      TERMINAL,
    );
    const { puller, requests } = fakePuller([page('7', [])]);
    await pullChanges(db, puller, TERMINAL);
    expect(requests[0]?.sinceVersion).toBe('7');
  });

  it('nunca retrocede el consecutivo que consumió la caja (regla 6)', async () => {
    const { db, query } = setup();
    await pullChanges(
      db,
      fakePuller([page('1', [range('1')])]).puller,
      TERMINAL,
    );
    await db.transaction((tx) =>
      tx.execute('UPDATE numbering_cursor SET next_number = 42', []),
    );

    // El servidor amplía el rango y trae un nextNumber viejo: solo cambia el tope.
    await pullChanges(
      db,
      fakePuller([page('2', [range('2', { rangeTo: 5000, nextNumber: 1 })])])
        .puller,
      TERMINAL,
    );

    expect(
      await query('SELECT range_to, next_number FROM numbering_cursor'),
    ).toEqual([{ range_to: 5000, next_number: 42 }]);
  });

  it('lo borrado o de otra terminal queda inactivo, nunca se borra', async () => {
    const { db, query } = setup();
    await pullChanges(
      db,
      fakePuller([page('3', [variant('1'), method('2'), range('3')])]).puller,
      TERMINAL,
    );
    await pullChanges(
      db,
      fakePuller([
        page('6', [
          {
            version: '4',
            entity: 'ProductVariant',
            entityId: VARIANT,
            data: null,
          },
          method('5', false),
          {
            version: '6',
            entity: 'NumberingRange',
            entityId: RANGE,
            data: null,
          },
        ]),
      ]).puller,
      TERMINAL,
    );

    expect(await query('SELECT active FROM catalog_variant')).toEqual([
      { active: 0 },
    ]);
    expect(await query('SELECT active FROM payment_method')).toEqual([
      { active: 0 },
    ]);
    expect(await query('SELECT active FROM numbering_cursor')).toEqual([
      { active: 0 },
    ]);
  });

  it('un SKU que pasa a otra variante no choca', async () => {
    const { db, query } = setup();
    const other = '0193a3e0-0000-7000-8000-00000000b099';
    await pullChanges(
      db,
      fakePuller([page('1', [variant('1')])]).puller,
      TERMINAL,
    );

    await pullChanges(
      db,
      fakePuller([page('2', [variant('2', { sku: 'AGUA-600' }, other)])])
        .puller,
      TERMINAL,
    );

    expect(
      await query('SELECT id, sku, active FROM catalog_variant ORDER BY id'),
    ).toEqual([
      { id: VARIANT, sku: `~${VARIANT}`, active: 0 },
      { id: other, sku: 'AGUA-600', active: 1 },
    ]);
  });

  it('si la página falla a mitad, no queda nada a medias', async () => {
    const { db, query } = setup();
    const broken = {
      ...range('2'),
      data: { ...(range('2').data as object), rangeTo: null },
    } as unknown as SyncChange;

    await expect(
      pullChanges(
        db,
        fakePuller([page('2', [variant('1'), broken])]).puller,
        TERMINAL,
      ),
    ).rejects.toThrow();

    expect(await query('SELECT * FROM catalog_variant')).toEqual([]);
    expect(await lastPulledVersion(db)).toBe('0');
  });

  it('no mezcla la base de otra terminal', async () => {
    const { db } = setup();
    await pullChanges(
      db,
      fakePuller([page('1', [terminal('1')])]).puller,
      TERMINAL,
    );
    const otherTerminal = '0193a5c2-0000-7000-8000-000000000001';

    await expect(
      db.transaction((tx) =>
        applyPullPage(
          tx,
          otherTerminal,
          page('2', [
            { ...terminal('2'), entityId: otherTerminal } as SyncChange,
          ]),
        ),
      ),
    ).rejects.toThrow(TerminalMismatchError);
  });

  it('ignora la terminal de otra caja y las entidades desconocidas', async () => {
    const { db, query } = setup();
    await pullChanges(
      db,
      fakePuller([
        page('2', [
          {
            ...terminal('1'),
            entityId: '0193a5c2-0000-7000-8000-000000000001',
          },
          {
            version: '2',
            entity: 'Customer',
            entityId: 'x',
            data: {},
          } as unknown as SyncChange,
        ]),
      ]).puller,
      TERMINAL,
    );
    expect(await query('SELECT * FROM terminal_config')).toEqual([]);
    expect(await lastPulledVersion(db)).toBe('2');
  });

  it('guarda las tarifas con sus versiones y los impuestos de cada variante', async () => {
    const { db, query } = setup();
    const IVA = '0193a3e0-0000-7000-8000-00000000d001';
    const IVA_19 = '0193a3e0-0000-7000-8000-00000000d002';
    const taxRate = (version: string, active = true): SyncChange => ({
      version,
      entity: 'TaxRate',
      entityId: IVA_19,
      data: {
        taxId: IVA,
        taxCode: 'IVA',
        kind: 'VAT',
        dianTaxCode: '01',
        name: 'IVA 19 %',
        calculation: 'PERCENT',
        rate: '19.0000',
        amountPerUnit: null,
        unitBasis: null,
        seriesCode: 'IVA_19',
        validFrom: '2017-01-01T05:00:00.000Z',
        validTo: null,
        active,
      },
    });
    const taxed = (
      version: string,
      taxes?: { taxId: string; rateId: string }[],
    ) =>
      ({
        ...variant(version),
        data: { ...(variant(version).data as object), taxes },
      }) as SyncChange;

    await pullChanges(
      db,
      fakePuller([
        page('2', [taxRate('1'), taxed('2', [{ taxId: IVA, rateId: IVA_19 }])]),
      ]).puller,
      TERMINAL,
    );
    expect(
      await query(
        'SELECT tax_code, rate, series_code, valid_from, active FROM tax_rate',
      ),
    ).toEqual([
      {
        tax_code: 'IVA',
        rate: '19.0000',
        series_code: 'IVA_19',
        valid_from: '2017-01-01T05:00:00.000Z',
        active: 1,
      },
    ]);
    expect(
      await query('SELECT variant_id, tax_id, rate_id FROM variant_tax'),
    ).toEqual([{ variant_id: VARIANT, tax_id: IVA, rate_id: IVA_19 }]);

    // Un servidor anterior no envía impuestos: se conservan.
    await pullChanges(
      db,
      fakePuller([page('3', [taxed('3')])]).puller,
      TERMINAL,
    );
    expect(await query('SELECT rate_id FROM variant_tax')).toHaveLength(1);

    // El producto queda excluido y la tarifa se borra: inactiva, no se borra.
    await pullChanges(
      db,
      fakePuller([page('5', [taxed('4', []), taxRate('5', false)])]).puller,
      TERMINAL,
    );
    expect(await query('SELECT * FROM variant_tax')).toEqual([]);
    expect(await query('SELECT active FROM tax_rate')).toEqual([{ active: 0 }]);
  });

  it('guarda los códigos de barras, el PLU de báscula y los formatos de la sucursal', async () => {
    const { db, query } = setup();
    const EAN = '0193a3e0-0000-7000-8000-00000000e001';
    const PACK = '0193a3e0-0000-7000-8000-00000000e002';
    const PLU = '0193a3e0-0000-7000-8000-00000000e003';
    const FORMAT = '0193a3e0-0000-7000-8000-00000000e004';
    const barcode = (
      version: string,
      id: string,
      data: Partial<{
        code: string;
        kind: string;
        packQuantity: string;
        active: boolean;
      }>,
    ): SyncChange => ({
      version,
      entity: 'Barcode',
      entityId: id,
      data: {
        variantId: VARIANT,
        code: '7702004003508',
        kind: 'EAN13',
        packQuantity: '1.0000',
        active: true,
        ...data,
      },
    });

    await pullChanges(
      db,
      fakePuller([
        page('4', [
          barcode('1', EAN, {}),
          barcode('2', PACK, {
            code: '17702004003505',
            kind: 'INTERNAL',
            packQuantity: '6.0000',
          }),
          barcode('3', PLU, { code: '01234', kind: 'SCALE_PLU' }),
          {
            version: '4',
            entity: 'ScaleLabelFormat',
            entityId: FORMAT,
            data: {
              prefix: '28',
              pluLength: 5,
              valueLength: 5,
              valueKind: 'PRICE',
              active: true,
            },
          },
        ]),
      ]).puller,
      TERMINAL,
    );
    expect(
      await query(
        'SELECT code, kind, pack_quantity, plu, active FROM barcode ORDER BY id',
      ),
    ).toEqual([
      {
        code: '7702004003508',
        kind: 'EAN13',
        pack_quantity: '1.0000',
        plu: null,
        active: 1,
      },
      {
        code: '17702004003505',
        kind: 'INTERNAL',
        pack_quantity: '6.0000',
        plu: null,
        active: 1,
      },
      {
        code: '01234',
        kind: 'SCALE_PLU',
        pack_quantity: '1.0000',
        plu: 1234,
        active: 1,
      },
    ]);
    expect(
      await query(
        'SELECT prefix, plu_length, value_length, value_kind, active FROM scale_label_format',
      ),
    ).toEqual([
      {
        prefix: '28',
        plu_length: 5,
        value_length: 5,
        value_kind: 'PRICE',
        active: 1,
      },
    ]);

    // El código pasa del empaque a otro id y el borrado queda inactivo. El
    // formato borrado o que pasó a otra sucursal (sin datos) se quita: sin
    // formatos, la caja vuelve al de por defecto.
    const MOVED = '0193a3e0-0000-7000-8000-00000000e005';
    await pullChanges(
      db,
      fakePuller([
        page('7', [
          barcode('5', MOVED, {
            code: '17702004003505',
            packQuantity: '12.0000',
          }),
          { version: '6', entity: 'Barcode', entityId: EAN, data: null },
          {
            version: '7',
            entity: 'ScaleLabelFormat',
            entityId: FORMAT,
            data: null,
          },
        ]),
      ]).puller,
      TERMINAL,
    );
    expect(
      await query(
        "SELECT id, pack_quantity, active FROM barcode WHERE code = '17702004003505'",
      ),
    ).toEqual([{ id: MOVED, pack_quantity: '12.0000', active: 1 }]);
    expect(
      await query(
        "SELECT id, active FROM barcode WHERE id IN ('" +
          EAN +
          "', '" +
          PACK +
          "') ORDER BY id",
      ),
    ).toEqual([
      { id: EAN, active: 0 },
      { id: PACK, active: 0 },
    ]);
    expect(await query('SELECT * FROM scale_label_format')).toEqual([]);
  });

  it('si la terminal cambia de sucursal, quita sus formatos y vuelve a pedir desde 0', async () => {
    const { db, query } = setup();
    const OTHER_BRANCH = '0193a3e0-0000-7000-8000-00000000b0ff';
    const format: SyncChange = {
      version: '2',
      entity: 'ScaleLabelFormat',
      entityId: '0193a3e0-0000-7000-8000-00000000e004',
      data: {
        prefix: '28',
        pluLength: 5,
        valueLength: 5,
        valueKind: 'PRICE',
        active: true,
      },
    };
    await pullChanges(
      db,
      fakePuller([page('2', [terminal('1'), format])]).puller,
      TERMINAL,
    );
    expect(await query('SELECT prefix FROM scale_label_format')).toEqual([
      { prefix: '28' },
    ]);

    const moved: SyncChange = {
      ...terminal('9'),
      data: { branchId: OTHER_BRANCH, warehouseId: WAREHOUSE, active: true },
    } as SyncChange;
    const { puller, requests } = fakePuller([
      page('9', [moved]),
      // Desde 0, con la sucursal nueva: no trae formatos.
      page('9', [moved]),
    ]);
    const result = await pullChanges(db, puller, TERMINAL);
    expect(requests.map((r) => r.sinceVersion)).toEqual(['2', '0']);
    expect(result).toMatchObject({ pages: 2, toVersion: '9' });
    expect(await query('SELECT * FROM scale_label_format')).toEqual([]);
    expect(await query('SELECT branch_id FROM terminal_config')).toEqual([
      { branch_id: OTHER_BRANCH },
    ]);
    expect(await lastPulledVersion(db)).toBe('9');
    expect(
      await query('SELECT scale_formats_pending_since AS p FROM sync_state'),
    ).toEqual([{ p: null }]);
  });

  it('si la terminal cambia de sucursal, quita los roles hasta que la recarga traiga los nuevos', async () => {
    const { db, query } = setup();
    const OTHER_BRANCH = '0193a3e0-0000-7000-8000-00000000b0ff';
    const ANA = '0193a3e0-0000-7000-8000-00000000d101';
    const CAJERO = '0193a3e0-0000-7000-8000-00000000d301';
    const role: SyncChange = {
      version: '2',
      entity: 'Role',
      entityId: CAJERO,
      data: { name: 'cajero', rules: [], active: true },
    };
    const ana = (version: string, roleIds: string[]): SyncChange => ({
      version,
      entity: 'User',
      entityId: ANA,
      data: {
        name: 'Ana Cajera',
        pinHash: roleIds.length ? 'scrypt$15$8$1$sal$hash' : null,
        roleIds,
        active: true,
      },
    });
    await pullChanges(
      db,
      fakePuller([page('3', [terminal('1'), role, ana('3', [CAJERO])])]).puller,
      TERMINAL,
    );
    expect(await query('SELECT role_id FROM pos_user_role')).toEqual([
      { role_id: CAJERO },
    ]);

    const moved = {
      ...terminal('9'),
      data: { branchId: OTHER_BRANCH, warehouseId: WAREHOUSE, active: true },
    } as SyncChange;
    // La recarga se corta tras la página del cambio: nadie conserva los
    // roles de la sucursal anterior.
    await pullChanges(db, fakePuller([page('9', [moved])]).puller, TERMINAL, 1);
    expect(await query('SELECT * FROM pos_user_role')).toEqual([]);

    // La recarga desde 0 trae a Ana con sus roles de la sucursal nueva (ninguno).
    await pullChanges(
      db,
      fakePuller([page('9', [moved, role, ana('9', [])])]).puller,
      TERMINAL,
    );
    expect(await query('SELECT * FROM pos_user_role')).toEqual([]);
    expect(await query('SELECT pin_hash FROM pos_user')).toEqual([
      { pin_hash: null },
    ]);
  });

  it('si la recarga por cambio de sucursal se corta, las etiquetas esperan a que termine', async () => {
    const { db, query } = setup();
    const OTHER_BRANCH = '0193a3e0-0000-7000-8000-00000000b0ff';
    await pullChanges(
      db,
      fakePuller([page('1', [terminal('1')])]).puller,
      TERMINAL,
    );
    const moved: SyncChange = {
      ...terminal('9'),
      data: { branchId: OTHER_BRANCH, warehouseId: WAREHOUSE, active: true },
    } as SyncChange;
    // La red se corta justo después de la página que trae el cambio.
    const cut: SyncPuller = {
      pull: async (request) => {
        if (request.sinceVersion === '1') return page('9', [moved]);
        throw new TypeError('fetch failed');
      },
    };
    await expect(pullChanges(db, cut, TERMINAL)).rejects.toThrow();
    const pending = () =>
      query('SELECT scale_formats_pending_since AS p FROM sync_state');
    expect(await pending()).toEqual([{ p: '2026-12-11T15:00:00.000Z' }]);

    // Una página intermedia de la recarga no la quita; la última sí.
    await pullChanges(
      db,
      fakePuller([page('5', [moved], true), page('9', [])]).puller,
      TERMINAL,
    );
    expect(await pending()).toEqual([{ p: null }]);
  });

  it('guarda usuarios con su PIN y roles; quitar un rol o borrar el usuario se refleja', async () => {
    const { db, query } = setup();
    const ANA = '0193a3e0-0000-7000-8000-00000000d101';
    const CAJERO = '0193a3e0-0000-7000-8000-00000000d301';
    const SUPERVISOR = '0193a3e0-0000-7000-8000-00000000d302';
    const rules = [{ action: 'create', subject: 'Sale' }];
    const role = (version: string, id: string, name: string): SyncChange => ({
      version,
      entity: 'Role',
      entityId: id,
      data: { name, rules, active: true },
    });
    const user = (
      version: string,
      patch: Partial<{
        pinHash: string | null;
        roleIds: string[];
        active: boolean;
      }> = {},
    ): SyncChange => ({
      version,
      entity: 'User',
      entityId: ANA,
      data: {
        name: 'Ana Cajera',
        pinHash: 'scrypt$15$8$1$sal$hash',
        roleIds: [CAJERO, SUPERVISOR],
        active: true,
        ...patch,
      },
    });

    await pullChanges(
      db,
      fakePuller([
        page('3', [
          role('1', CAJERO, 'cajero'),
          role('2', SUPERVISOR, 'supervisor'),
          user('3'),
        ]),
      ]).puller,
      TERMINAL,
    );
    expect(await query('SELECT name, pin_hash, active FROM pos_user')).toEqual([
      { name: 'Ana Cajera', pin_hash: 'scrypt$15$8$1$sal$hash', active: 1 },
    ]);
    expect(
      await query('SELECT role_id FROM pos_user_role ORDER BY role_id'),
    ).toEqual([{ role_id: CAJERO }, { role_id: SUPERVISOR }]);
    expect(await query('SELECT name, rules FROM pos_role ORDER BY id')).toEqual(
      [
        { name: 'cajero', rules: JSON.stringify(rules) },
        { name: 'supervisor', rules: JSON.stringify(rules) },
      ],
    );

    // Pierde el rol de supervisor y le borran el PIN.
    await pullChanges(
      db,
      fakePuller([page('4', [user('4', { roleIds: [CAJERO], pinHash: null })])])
        .puller,
      TERMINAL,
    );
    expect(await query('SELECT role_id FROM pos_user_role')).toEqual([
      { role_id: CAJERO },
    ]);
    expect(await query('SELECT pin_hash FROM pos_user')).toEqual([
      { pin_hash: null },
    ]);

    // Usuario y rol borrados: quedan inactivos (hay ventas con ese cajero).
    await pullChanges(
      db,
      fakePuller([
        page('6', [
          { version: '5', entity: 'User', entityId: ANA, data: null },
          { version: '6', entity: 'Role', entityId: CAJERO, data: null },
        ]),
      ]).puller,
      TERMINAL,
    );
    expect(await query('SELECT active FROM pos_user')).toEqual([{ active: 0 }]);
    expect(await query('SELECT id, active FROM pos_role ORDER BY id')).toEqual([
      { id: CAJERO, active: 0 },
      { id: SUPERVISOR, active: 1 },
    ]);
  });
});
