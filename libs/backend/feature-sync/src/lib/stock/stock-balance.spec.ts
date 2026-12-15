import type { TxClient } from '../event-handler';
import {
  applyStockMovements,
  groupStockDeltas,
  type StockMovementDelta,
} from './stock-balance';

const W = '0193a3e0-0000-7000-8000-00000000b002';
const W2 = '0193a3e0-0000-7000-8000-00000000b003';
const AGUA = '0193a3e0-0000-7000-8000-0000000000a1';
const GASEOSA = '0193a3e0-0000-7000-8000-0000000000a2';
const LOTE = '0193a3e0-0000-7000-8000-0000000000c1';

const move = (
  variantId: string,
  quantity: string,
  extra: Partial<StockMovementDelta> = {},
): StockMovementDelta => ({
  warehouseId: W,
  variantId,
  lotId: null,
  quantity,
  occurredAt: new Date('2026-12-15T15:00:00Z'),
  ...extra,
});

describe('groupStockDeltas', () => {
  it('suma los movimientos de la misma llave con decimales exactos', () => {
    const [d] = groupStockDeltas([
      move(AGUA, '-0.1'),
      move(AGUA, '-0.2'),
      move(AGUA, '-1.2500'),
    ]);
    expect(d.quantity.toFixed()).toBe('-1.55');
  });

  it('el lote separa la llave; sin lote es una llave propia', () => {
    const deltas = groupStockDeltas([
      move(AGUA, '-1'),
      move(AGUA, '-2', { lotId: LOTE }),
      move(AGUA, '-3'),
    ]);
    expect(deltas.map((d) => [d.lotId, d.quantity.toFixed()])).toEqual([
      [null, '-4'],
      [LOTE, '-2'],
    ]);
  });

  it('ordena siempre igual (bodega, variante, lote) sin importar el orden de las líneas', () => {
    const key = (d: { warehouseId: string; variantId: string }) =>
      `${d.warehouseId}/${d.variantId}`;
    const a = groupStockDeltas([
      move(GASEOSA, '-1'),
      move(AGUA, '-1', { warehouseId: W2 }),
      move(AGUA, '-1'),
    ]).map(key);
    const b = groupStockDeltas([
      move(AGUA, '-1'),
      move(AGUA, '-1', { warehouseId: W2 }),
      move(GASEOSA, '-1'),
    ]).map(key);
    expect(a).toEqual(b);
    expect(a).toEqual([`${W}/${AGUA}`, `${W}/${GASEOSA}`, `${W2}/${AGUA}`]);
  });

  it('redondea cada movimiento a 4 decimales como la columna, antes de sumar', () => {
    // Dos líneas de −0,00005 quedan en la base como −0,0001 cada una.
    const [d] = groupStockDeltas([
      move(AGUA, '-0.00005'),
      move(AGUA, '-0.00005'),
    ]);
    expect(d.quantity.toFixed()).toBe('-0.0002');
    const [up] = groupStockDeltas([move(AGUA, '0.00005')]);
    expect(up.quantity.toFixed()).toBe('0.0001');
  });

  it('el mismo uuid en mayúsculas es la misma llave', () => {
    const deltas = groupStockDeltas([
      move(AGUA, '-1'),
      move(AGUA.toUpperCase(), '-2', { warehouseId: W.toUpperCase() }),
    ]);
    expect(deltas).toHaveLength(1);
    expect(deltas[0]).toMatchObject({ warehouseId: W, variantId: AGUA });
    expect(deltas[0].quantity.toFixed()).toBe('-3');
  });

  it('guarda la hora del movimiento más reciente de la llave', () => {
    const [d] = groupStockDeltas([
      move(AGUA, '-1', { occurredAt: new Date('2026-12-15T16:00:00Z') }),
      move(AGUA, '-1', { occurredAt: new Date('2026-12-15T14:00:00Z') }),
    ]);
    expect(d.lastMovementAt.toISOString()).toBe('2026-12-15T16:00:00.000Z');
  });
});

describe('applyStockMovements', () => {
  function fakeTx() {
    const calls: { sql: string; values: unknown[] }[] = [];
    const tx = {
      $executeRaw: async (
        strings: TemplateStringsArray,
        ...values: unknown[]
      ) => {
        calls.push({ sql: strings.join('?'), values });
        return 1;
      },
    } as unknown as TxClient;
    return { tx, calls };
  }

  it('un upsert por llave que suma en la base, en el orden de las llaves', async () => {
    const { tx, calls } = fakeTx();
    await applyStockMovements(tx, [
      move(GASEOSA, '-2'),
      move(AGUA, '-1'),
      move(GASEOSA, '-1'),
    ]);
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      expect(c.sql).toContain(
        'ON CONFLICT ("warehouseId", "variantId", "lotId")',
      );
      expect(c.sql).toContain(
        '"StockBalance"."quantity" + EXCLUDED."quantity"',
      );
    }
    // id, bodega, variante, lote, cantidad, hora.
    expect(calls.map((c) => [c.values[2], c.values[4]])).toEqual([
      [AGUA, '-1'],
      [GASEOSA, '-3'],
    ]);
  });

  it('una llave que suma cero no escribe nada', async () => {
    const { tx, calls } = fakeTx();
    await applyStockMovements(tx, [move(AGUA, '-1'), move(AGUA, '1')]);
    expect(calls).toHaveLength(0);
  });
});
