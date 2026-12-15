import { Prisma } from '@mt-pos/backend-tenancy';
import { newId } from '@mt-pos/shared-domain';
import type { TxClient } from '../event-handler';

/**
 * Lo que un movimiento de inventario le suma al saldo de su llave
 * (bodega, variante, lote). `quantity` es con signo: negativa si sale.
 */
export interface StockMovementDelta {
  readonly warehouseId: string;
  readonly variantId: string;
  readonly lotId: string | null;
  /** Decimal en texto, como llega en el payload (`Decimal(18,4)`). */
  readonly quantity: string;
  /** Hora del dispositivo del movimiento. */
  readonly occurredAt: Date;
}

/** Suma de los movimientos de una llave, lista para el upsert. */
export interface StockBalanceDelta {
  readonly warehouseId: string;
  readonly variantId: string;
  readonly lotId: string | null;
  readonly quantity: Prisma.Decimal;
  readonly lastMovementAt: Date;
}

/**
 * Agrupa los movimientos por llave y los ordena siempre igual (bodega,
 * variante, lote; sin lote primero). Dos transacciones que tocan las mismas
 * llaves las bloquean en el mismo orden y no se interbloquean.
 */
export function groupStockDeltas(
  movements: readonly StockMovementDelta[],
): StockBalanceDelta[] {
  const byKey = new Map<string, StockBalanceDelta>();
  for (const m of movements) {
    // Uuid en minúsculas: la misma fila es la misma llave y el orden de
    // bloqueo no depende de cómo los escribió la caja.
    const warehouseId = m.warehouseId.toLowerCase();
    const variantId = m.variantId.toLowerCase();
    const lotId = m.lotId?.toLowerCase() ?? null;
    const key = `${warehouseId}|${variantId}|${lotId ?? ''}`;
    const prev = byKey.get(key);
    byKey.set(key, {
      warehouseId,
      variantId,
      lotId,
      // Cada movimiento queda en Decimal(18,4) redondeado (mitad lejos de
      // cero, como Postgres): el saldo suma lo mismo que la columna guarda.
      quantity: (prev?.quantity ?? new Prisma.Decimal(0)).plus(
        new Prisma.Decimal(m.quantity).toDecimalPlaces(
          4,
          Prisma.Decimal.ROUND_HALF_UP,
        ),
      ),
      lastMovementAt:
        prev && prev.lastMovementAt > m.occurredAt
          ? prev.lastMovementAt
          : m.occurredAt,
    });
  }
  return [...byKey.values()].sort(
    (a, b) =>
      compare(a.warehouseId, b.warehouseId) ||
      compare(a.variantId, b.variantId) ||
      compare(a.lotId ?? '', b.lotId ?? ''),
  );
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Materializa `StockBalance` con los movimientos que el evento acaba de
 * registrar, en la misma transacción (regla 5; docs/arquitectura.md §2,
 * «Saldo de inventario»). Es la única forma de escribir el saldo: nunca se
 * pone un número directo.
 *
 * El upsert suma en la base (`quantity = quantity + x`): dos cajas que venden
 * la misma variante se esperan en el bloqueo de la fila y ninguna pisa a la
 * otra, en READ COMMITTED. Va en SQL porque Prisma no expresa el incremento
 * contra el único `NULLS NOT DISTINCT` de `(warehouseId, variantId, lotId)`.
 *
 * El costo promedio no cambia: una venta no lo mueve y las entradas aún no
 * existen. Un saldo nuevo arranca en 0. El saldo puede quedar negativo (venta
 * sin stock offline, §2): se registra igual.
 */
export async function applyStockMovements(
  tx: TxClient,
  movements: readonly StockMovementDelta[],
): Promise<void> {
  for (const d of groupStockDeltas(movements)) {
    if (d.quantity.isZero()) continue;
    await tx.$executeRaw`
      INSERT INTO "StockBalance"
        ("id", "warehouseId", "variantId", "lotId", "quantity", "averageCost", "lastMovementAt", "updatedAt")
      VALUES (
        ${newId()}::uuid, ${d.warehouseId}::uuid, ${d.variantId}::uuid, ${d.lotId}::uuid,
        ${d.quantity.toFixed()}::numeric, 0,
        ${d.lastMovementAt.toISOString()}::timestamptz AT TIME ZONE 'UTC',
        now() AT TIME ZONE 'UTC'
      )
      ON CONFLICT ("warehouseId", "variantId", "lotId") DO UPDATE SET
        "quantity" = "StockBalance"."quantity" + EXCLUDED."quantity",
        "lastMovementAt" = GREATEST("StockBalance"."lastMovementAt", EXCLUDED."lastMovementAt"),
        "updatedAt" = EXCLUDED."updatedAt"`;
  }
}
