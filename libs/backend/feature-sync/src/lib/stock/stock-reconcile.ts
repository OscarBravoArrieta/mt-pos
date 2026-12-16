import type { Prisma, TenantPrismaClient } from '@mt-pos/backend-tenancy';
import { newId } from '@mt-pos/shared-domain';

/** Llave de un saldo. */
export interface StockKey {
  readonly warehouseId: string;
  readonly variantId: string;
  readonly lotId: string | null;
}

/** Un saldo que no es la suma de sus movimientos. Decimales en texto. */
export interface StockDifference extends StockKey {
  /** Suma de los movimientos de la llave. */
  readonly expected: string;
  /** Lo que tiene `StockBalance`; `null` si la fila no existe. */
  readonly actual: string | null;
}

/** Un saldo negativo (venta sin stock offline, docs/arquitectura.md §2). */
export interface NegativeStock extends StockKey {
  readonly quantity: string;
}

export interface StockReconcileReport {
  readonly differences: readonly StockDifference[];
  /** Saldos negativos según los movimientos, para revisión. */
  readonly negatives: readonly NegativeStock[];
  /** `true` si se reconstruyeron los saldos con diferencias. */
  readonly fixed: boolean;
}

interface Row {
  warehouseId: string;
  variantId: string;
  lotId: string | null;
  expected: string;
  actual: string | null;
  differs: boolean;
}

/**
 * Compara cada `StockBalance` con la suma de sus `InventoryMovement`
 * (docs/arquitectura.md §2, «Saldo de inventario»). Con `fix`, reconstruye
 * desde los movimientos los saldos que no cuadran: los movimientos son la
 * verdad (regla 5) y el saldo es solo su proyección.
 *
 * Con `fix` corre en una transacción que primero bloquea `StockBalance`
 * contra escrituras (`SHARE ROW EXCLUSIVE`): un `syncPush` que llegue
 * mientras tanto espera y suma su movimiento después, sobre el saldo ya
 * reconstruido. Las lecturas siguen. Si el push espera más que su propia
 * transacción (20 s), queda FAILED y la caja reintenta: el `--fix` de todo el
 * comercio se corre fuera del horario de venta.
 */
export async function reconcileStock(
  db: TenantPrismaClient,
  options: {
    readonly fix: boolean;
    /** Solo esta variante (soporte, pruebas); por defecto, todas. */
    readonly variantId?: string;
  },
): Promise<StockReconcileReport> {
  const variantId = options.variantId ?? null;
  return db.$transaction(
    async (tx) => {
      if (options.fix) {
        // Sin esperar de más: si hay escrituras largas, mejor fallar y
        // repetir. Mientras dura el bloqueo, cada syncPush espera; si su
        // transacción vence, queda FAILED y la caja reintenta.
        await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
        await tx.$executeRaw`SET LOCAL statement_timeout = '60s'`;
        await tx.$executeRaw`LOCK TABLE "StockBalance" IN SHARE ROW EXCLUSIVE MODE`;
      }
      const rows = await tx.$queryRaw<Row[]>`
        WITH sums AS (
          SELECT "warehouseId", "variantId", "lotId", SUM("quantity") AS quantity
          FROM "InventoryMovement"
          WHERE ${variantId}::uuid IS NULL OR "variantId" = ${variantId}::uuid
          GROUP BY "warehouseId", "variantId", "lotId"
        )
        SELECT COALESCE(s."warehouseId", b."warehouseId")::text AS "warehouseId",
               COALESCE(s."variantId", b."variantId")::text AS "variantId",
               COALESCE(s."lotId", b."lotId")::text AS "lotId",
               COALESCE(s.quantity, 0)::text AS expected,
               b."quantity"::text AS actual,
               COALESCE(s.quantity, 0) <> COALESCE(b."quantity", 0) AS differs
        FROM sums s
        FULL OUTER JOIN "StockBalance" b
          ON b."warehouseId" = s."warehouseId"
         AND b."variantId" = s."variantId"
         AND b."lotId" IS NOT DISTINCT FROM s."lotId"
        WHERE (${variantId}::uuid IS NULL
               OR COALESCE(s."variantId", b."variantId") = ${variantId}::uuid)
          AND (COALESCE(s.quantity, 0) <> COALESCE(b."quantity", 0)
               OR COALESCE(s.quantity, 0) < 0)
        ORDER BY 1, 2, 3`;

      const differences: StockDifference[] = [];
      const negatives: NegativeStock[] = [];
      for (const r of rows) {
        const key = {
          warehouseId: r.warehouseId,
          variantId: r.variantId,
          lotId: r.lotId,
        };
        if (r.expected.startsWith('-')) {
          negatives.push({ ...key, quantity: r.expected });
        }
        if (r.differs) {
          differences.push({ ...key, expected: r.expected, actual: r.actual });
        }
      }
      if (options.fix && differences.length > 0) {
        await rebuild(tx, differences);
      }
      return { differences, negatives, fixed: options.fix };
    },
    { maxWait: 10_000, timeout: 120_000 },
  );
}

/**
 * Pone en cada saldo la suma de sus movimientos, en una sola sentencia (solo
 * la conciliación). Los ids de las filas nuevas nacen aquí, UUIDv7 como el
 * resto; si la fila ya existe, se conserva el suyo.
 */
async function rebuild(
  tx: Prisma.TransactionClient,
  keys: readonly StockKey[],
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO "StockBalance"
      ("id", "warehouseId", "variantId", "lotId", "quantity", "averageCost", "lastMovementAt", "updatedAt")
    SELECT k.id, k.warehouse, k.variant, k.lot,
           COALESCE(s.quantity, 0), 0, s.last, now() AT TIME ZONE 'UTC'
    FROM unnest(
      ${keys.map(() => newId())}::uuid[],
      ${keys.map((k) => k.warehouseId)}::uuid[],
      ${keys.map((k) => k.variantId)}::uuid[],
      ${keys.map((k) => k.lotId)}::uuid[]
    ) AS k(id, warehouse, variant, lot)
    LEFT JOIN LATERAL (
      SELECT SUM(m."quantity") AS quantity, MAX(m."occurredAt") AS last
      FROM "InventoryMovement" m
      WHERE m."warehouseId" = k.warehouse
        AND m."variantId" = k.variant
        AND m."lotId" IS NOT DISTINCT FROM k.lot
    ) s ON true
    ON CONFLICT ("warehouseId", "variantId", "lotId") DO UPDATE SET
      "quantity" = EXCLUDED."quantity",
      "lastMovementAt" = EXCLUDED."lastMovementAt",
      "updatedAt" = EXCLUDED."updatedAt"`;
}
