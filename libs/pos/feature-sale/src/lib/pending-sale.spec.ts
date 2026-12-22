// Cobro en curso tras un reinicio (docs/specs/dispositivos.md, «Ventas
// idempotentes»), contra SQLite real con las migraciones locales del disco.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  openNodeLocalDatabase,
  seedPosUser,
} from '@mt-pos/pos-local-db/testing';
import type { LocalDatabase } from '@mt-pos/pos-sync';
import { SYSTEM_ROLES } from '@mt-pos/shared-authz';
import { newId } from '@mt-pos/shared-domain';
import { completeSale, type CompleteSaleInput } from './complete-sale';
import {
  abandonCharge,
  beginCharge,
  resolvePendingSale,
  type PendingSale,
} from './pending-sale';

const TERMINAL = '0193a3e0-0000-7000-8000-00000000d001';
const WATER = '0193a3e0-0000-7000-8000-00000000d004';
const CASH = '0193a3e0-0000-7000-8000-00000000d005';
const CASHIER = '0193a3e0-0000-7000-8000-00000000d007';

const ctx = {
  terminalId: TERMINAL,
  now: () => new Date('2026-12-01T15:00:00.000Z'),
};

function enroll(raw: DatabaseSync) {
  raw
    .prepare(
      'INSERT INTO terminal_config (id, terminal_id, branch_id, warehouse_id) VALUES (1, ?, ?, ?)',
    )
    .run(TERMINAL, newId(), newId());
  raw
    .prepare(
      'INSERT INTO sync_state (id, terminal_id, online, clock_skew_ms, initial_pull_at) VALUES (1, ?, 1, 0, ?)',
    )
    .run(TERMINAL, '2026-12-01T00:00:00.000Z');
  raw
    .prepare(
      'INSERT INTO catalog_variant (id, sku, name, price) VALUES (?, ?, ?, ?)',
    )
    .run(WATER, 'AGUA-600', 'Agua 600 ml', '2000.00');
  seedPosUser(raw, { id: CASHIER, name: 'Ana', rules: SYSTEM_ROLES.cajero });
  raw
    .prepare(
      'INSERT INTO payment_method (id, code, name, type, allows_change) VALUES (?, ?, ?, ?, ?)',
    )
    .run(CASH, 'CASH', 'Efectivo', 'CASH', 1);
  raw
    .prepare(
      `INSERT INTO numbering_cursor (numbering_range_id, document_type, prefix, range_to, next_number, valid_to)
       VALUES (?, 'POS_EQUIVALENT', 'CJ1', 5000, 1, '2027-12-31')`,
    )
    .run(newId());
}

const buyWater = (tendered?: string): CompleteSaleInput => ({
  saleId: newId(),
  cashierId: CASHIER,
  lines: [{ variantId: WATER, quantity: '1' }],
  payment: { paymentMethodId: CASH, tendered },
});

/**
 * Un intento de la pantalla: marca el intento, lo guarda en localStorage
 * (ida y vuelta por JSON) y cobra. Devuelve lo guardado.
 */
async function charge(
  db: LocalDatabase,
  input = buyWater(),
  commit = true,
): Promise<PendingSale> {
  const stored = JSON.parse(
    JSON.stringify(await beginCharge(db, input)),
  ) as PendingSale;
  if (commit) await completeSale(db, ctx, stored.input);
  return stored;
}

const marks = (raw: DatabaseSync) =>
  raw.prepare('SELECT sale_id FROM pending_charge').all() as {
    sale_id: string;
  }[];

describe('cobro en curso tras un reinicio', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mt-pos-pending-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('un cobro que hizo COMMIT se confirma con su número y su cambio, y su marca se borra', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    const stored = await charge(db, buyWater('5000'));

    expect(await resolvePendingSale(db, stored)).toEqual({
      status: 'CONFIRMED',
      sale: expect.objectContaining({
        saleId: stored.input.saleId,
        documentNumber: 'CJ11',
        change: '3000.00',
      }),
    });
    expect(marks(raw)).toEqual([]);
  });

  it('en la misma base, un cobro sin COMMIT no ocurrió y se reintenta con el pedido guardado', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    const stored = await charge(db, buyWater(), false);

    const resolution = await resolvePendingSale(db, stored);
    expect(resolution).toEqual({ status: 'NOT_FOUND', input: stored.input });
    if (resolution.status !== 'NOT_FOUND') throw new Error('inesperado');
    // El reintento empieza otra vez por beginCharge, con el mismo pedido.
    const retry = await charge(db, resolution.input, false);
    expect(retry.attemptId).not.toBe(stored.attemptId);
    const sale = await completeSale(db, ctx, retry.input);
    expect(sale).toMatchObject({
      saleId: stored.input.saleId,
      replayed: false,
    });
    expect(marks(raw)).toEqual([]);
  });

  it('un cobro que falla y no se reintenta deja su marca hasta abandonCharge', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    const input = buyWater('100'); // no alcanza
    await beginCharge(db, input);
    await expect(completeSale(db, ctx, input)).rejects.toMatchObject({
      code: 'INSUFFICIENT_PAYMENT',
    });
    expect(marks(raw)).toEqual([{ sale_id: input.saleId }]);
    await abandonCharge(db, input.saleId);
    expect(marks(raw)).toEqual([]);
  });

  it('respaldo restaurado (de antes del cobro, a cualquier hora): desconocido, no «no ocurrió»', async () => {
    const path = join(dir, 'caja.db');
    const backupPath = join(dir, 'respaldo.db');
    const original = openNodeLocalDatabase(path);
    let stored: unknown;
    try {
      enroll(original.raw);
      await completeSale(original.db, ctx, buyWater());
      // Respaldo nocturno, después del último evento: el outbox no cambia
      // hasta el cobro de la mañana.
      original.raw.exec(`VACUUM INTO '${backupPath.replaceAll("'", "''")}'`);
      stored = await charge(original.db);
    } finally {
      original.raw.close();
    }

    // Falla el disco y se restaura el respaldo.
    const restored = openNodeLocalDatabase(backupPath);
    try {
      expect(await resolvePendingSale(restored.db, stored)).toEqual({
        status: 'UNKNOWN',
        reason: 'NOT_STARTED_IN_THIS_DATABASE',
      });
    } finally {
      restored.raw.close();
    }
  });

  it('respaldo tomado entre dos intentos: trae la marca del intento anterior y da desconocido', async () => {
    const path = join(dir, 'caja.db');
    const backupPath = join(dir, 'respaldo.db');
    const original = openNodeLocalDatabase(path);
    let stored: PendingSale;
    try {
      enroll(original.raw);
      // 21:59: se va la luz a mitad del cobro, sin COMMIT.
      const first = await charge(original.db, buyWater(), false);
      // 23:00: respaldo nocturno, con la marca y sin la venta.
      original.raw.exec(`VACUUM INTO '${backupPath.replaceAll("'", "''")}'`);
      // En la mañana: no ocurrió; se reintenta, cierra y la pantalla muere.
      expect((await resolvePendingSale(original.db, first)).status).toBe(
        'NOT_FOUND',
      );
      stored = await charge(original.db, first.input);
    } finally {
      original.raw.close();
    }

    // Falla el disco y se restaura el respaldo de las 23:00.
    const restored = openNodeLocalDatabase(backupPath);
    try {
      expect(await resolvePendingSale(restored.db, stored)).toEqual({
        status: 'UNKNOWN',
        reason: 'NOT_STARTED_IN_THIS_DATABASE',
      });
    } finally {
      restored.raw.close();
    }
  });

  it('base nueva (o caja re-enrolada con base limpia): desconocido', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    const stored = await charge(db);

    const fresh = openNodeLocalDatabase();
    enroll(fresh.raw);
    expect(await resolvePendingSale(fresh.db, stored)).toEqual({
      status: 'UNKNOWN',
      reason: 'NOT_STARTED_IN_THIS_DATABASE',
    });
  });

  it('con la caja marcada como base vieja, un cobro que no aparece es desconocido', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    const stored = await charge(db, buyWater(), false);
    raw
      .prepare('UPDATE sync_state SET stale_since = ? WHERE id = 1')
      .run('2026-12-01T16:00:00.000Z');

    expect(await resolvePendingSale(db, stored)).toEqual({
      status: 'UNKNOWN',
      reason: 'STALE_LOCAL_DATA',
    });
  });

  it.each<[string, unknown]>([
    ['nada', null],
    ['un texto', 'venta'],
    ['solo el pedido, sin token', buyWater()],
    ['un token inválido', { input: buyWater(), attemptId: 'x' }],
    [
      'sin saleId válido',
      { input: { ...buyWater(), saleId: 'x' }, attemptId: newId() },
    ],
    [
      'sin líneas',
      { input: { ...buyWater(), lines: 'agua' }, attemptId: newId() },
    ],
    [
      'sin medio de pago',
      { input: { ...buyWater(), payment: null }, attemptId: newId() },
    ],
  ])('lo guardado con %s no se puede leer: desconocido', async (_n, stored) => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    expect(await resolvePendingSale(db, stored)).toEqual({
      status: 'UNKNOWN',
      reason: 'INVALID_PENDING_SALE',
    });
  });

  it('beginCharge es repetible y borra marcas de más de 7 días que nadie resolvió', async () => {
    const { db, raw } = openNodeLocalDatabase();
    enroll(raw);
    const old = buyWater();
    await beginCharge(db, old, new Date('2026-11-20T10:00:00.000Z'));
    const recent = buyWater();
    await beginCharge(db, recent, new Date('2026-11-28T10:00:00.000Z'));
    const input = buyWater();
    const now = new Date('2026-12-01T10:00:00.000Z');
    await beginCharge(db, input, now);
    await beginCharge(db, input, now);

    expect(
      marks(raw)
        .map((m) => m.sale_id)
        .sort(),
    ).toEqual([recent.saleId, input.saleId].sort());
    await expect(beginCharge(db, { ...input, saleId: 'x' })).rejects.toThrow(
      'inválido',
    );
  });
});
