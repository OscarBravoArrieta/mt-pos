// Verificación de la prueba offline contra la base real del servidor (Neon).
// Compara cada venta del servidor con el tiquete que imprimió la caja (tablas
// locales, no la memoria del arnés): número DIAN, rango, total, cantidades,
// pago y movimientos de inventario por id. Y exige que las fallas de red y el
// reinicio se hayan ejercitado de verdad (docs/arquitectura.md §8).
import type { TenantPrismaClient } from '@mt-pos/backend-tenancy';
import type { SaleCompletedPayload } from '@mt-pos/shared-contracts';
import type { Caja } from './caja';

export interface Check {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

const check = (name: string, ok: boolean, detail: string): Check => ({
  name,
  ok,
  detail,
});

interface LocalSale {
  id: string;
  prefix: string;
  number: number;
  rangeId: string;
  total: string;
  quantities: string;
}

async function localSales(caja: Caja): Promise<Map<string, LocalSale>> {
  const sales = await caja.query<{
    id: string;
    document_prefix: string;
    document_number: number;
    numbering_range_id: string;
    total: string;
  }>(
    'SELECT id, document_prefix, document_number, numbering_range_id, total FROM sale',
  );
  const lines = await caja.query<{ sale_id: string; quantity: string }>(
    'SELECT sale_id, quantity FROM sale_line ORDER BY sale_id, line_number',
  );
  const qty = new Map<string, string[]>();
  for (const l of lines)
    qty.set(l.sale_id, [
      ...(qty.get(l.sale_id) ?? []),
      String(Number(l.quantity)),
    ]);
  return new Map(
    sales.map((s) => [
      s.id,
      {
        id: s.id,
        prefix: s.document_prefix,
        number: s.document_number,
        rangeId: s.numbering_range_id,
        total: Number(s.total).toFixed(2),
        quantities: (qty.get(s.id) ?? []).join(','),
      },
    ]),
  );
}

/** Movimientos que la caja envió, sacados del outbox: id → cantidad. */
async function localMovements(caja: Caja): Promise<Map<string, string>> {
  const rows = await caja.query<{ payload: string }>(
    "SELECT payload FROM outbox WHERE event_type = 'SaleCompleted'",
  );
  const movements = new Map<string, string>();
  for (const row of rows) {
    const payload = (
      JSON.parse(row.payload) as { payload: SaleCompletedPayload }
    ).payload;
    for (const m of payload.inventoryMovements)
      movements.set(m.id, String(Number(m.quantity)));
  }
  return movements;
}

/**
 * Brecha entre `StockBalance` y la suma de `InventoryMovement` por llave
 * (bodega, variante, lote), en texto decimal y leída en una sola sentencia.
 * Las llaves sin brecha no aparecen.
 *
 * La base de pruebas tiene movimientos de corridas de antes de materializar
 * el saldo: se toma una línea base al empezar y al final se exige la misma
 * brecha. Si las ventas de la corrida movieron el saldo exactamente lo que
 * sumaron sus movimientos, la brecha no cambia (docs/arquitectura.md §2).
 */
export async function stockGaps(
  prisma: TenantPrismaClient,
): Promise<Map<string, string>> {
  const rows = await prisma.$queryRaw<{ key: string; gap: string }[]>`
    WITH sums AS (
      SELECT "warehouseId", "variantId", "lotId", SUM("quantity") AS quantity
      FROM "InventoryMovement"
      GROUP BY "warehouseId", "variantId", "lotId"
    )
    SELECT concat_ws('/', COALESCE(s."warehouseId", b."warehouseId"),
                     COALESCE(s."variantId", b."variantId"),
                     COALESCE(s."lotId", b."lotId")) AS key,
           (COALESCE(b."quantity", 0) - COALESCE(s.quantity, 0))::text AS gap
    FROM sums s
    FULL OUTER JOIN "StockBalance" b
      ON b."warehouseId" = s."warehouseId"
     AND b."variantId" = s."variantId"
     AND b."lotId" IS NOT DISTINCT FROM s."lotId"
    WHERE COALESCE(b."quantity", 0) <> COALESCE(s.quantity, 0)`;
  return new Map(rows.map((r) => [r.key, r.gap]));
}

/**
 * `StockBalance` siguió a los movimientos de la corrida: cada llave conserva
 * la brecha de la línea base (ver `stockGaps`).
 */
export async function checkStockBalance(
  prisma: TenantPrismaClient,
  baseline: ReadonlyMap<string, string>,
  terminalIds: readonly string[],
): Promise<Check> {
  const now = await stockGaps(prisma);
  // Que haya habido contención: las cajas de la corrida movieron al menos
  // una misma llave.
  const [shared] = await prisma.$queryRaw<{ n: bigint }[]>`
    SELECT count(*) AS n FROM (
      SELECT 1 FROM "InventoryMovement"
      WHERE "terminalId" = ANY(${[...terminalIds]}::uuid[])
      GROUP BY "warehouseId", "variantId", "lotId"
      HAVING count(DISTINCT "terminalId") = ${terminalIds.length}
    ) k`;
  const sharedKeys = Number(shared?.n ?? 0);
  const keys = new Set([...baseline.keys(), ...now.keys()]);
  const changed = [...keys].filter(
    (k) => Number(baseline.get(k) ?? 0) !== Number(now.get(k) ?? 0),
  );
  return check(
    'StockBalance = suma de movimientos: el saldo bajó exactamente lo vendido, con las dos cajas sobre las mismas variantes',
    changed.length === 0 && sharedKeys > 0,
    changed.length > 0
      ? `cambió la brecha en ${changed.slice(0, 3).join(', ')}`
      : sharedKeys === 0
        ? 'las cajas no vendieron ninguna variante en común: no hubo contención'
        : `${sharedKeys} llaves vendidas por las ${terminalIds.length} cajas; brecha previa sin cambios en ${baseline.size} llaves (movimientos de antes del saldo)`,
  );
}

export async function verify(
  prisma: TenantPrismaClient,
  cajas: readonly Caja[],
): Promise<Check[]> {
  const checks: Check[] = [];
  const terminalIds = cajas.map((c) => c.setup.terminalId);
  let totalSales = 0;

  for (const caja of cajas) {
    const { name, terminalId, numbering } = caja.setup;
    const local = await localSales(caja);
    totalSales += local.size;

    // 1. La caja confirmó todo su outbox.
    const [notApplied] = await caja.query<{ n: number }>(
      "SELECT COUNT(*) AS n FROM outbox WHERE status <> 'APPLIED' OR needs_review = 1",
    );
    checks.push(
      check(
        `${name}: outbox local todo APPLIED`,
        notApplied?.n === 0,
        JSON.stringify(await caja.outboxStatus()),
      ),
    );

    // 2 y 3. Cada venta del servidor es exactamente la del tiquete de la caja.
    const server = await prisma.sale.findMany({
      where: { terminalId },
      select: {
        id: true,
        total: true,
        localSeq: true,
        lines: { select: { quantity: true }, orderBy: { lineNumber: 'asc' } },
        payments: { select: { amount: true } },
        fiscalDocuments: {
          select: { prefix: true, number: true, numberingRangeId: true },
        },
      },
    });
    const serverIds = new Set(server.map((s) => s.id));
    const missing = [...local.keys()].filter((id) => !serverIds.has(id));
    const extra = server.filter((s) => !local.has(s.id)).map((s) => s.id);
    checks.push(
      check(
        `${name}: ventas en el servidor = ventas de la caja (sin pérdidas ni duplicados)`,
        missing.length === 0 &&
          extra.length === 0 &&
          server.length === local.size,
        `caja ${local.size}, servidor ${server.length}, faltan ${missing.length}, sobran ${extra.length}`,
      ),
    );
    const mismatches = server.filter((s) => {
      const l = local.get(s.id);
      const doc = s.fiscalDocuments[0];
      return (
        !l ||
        s.fiscalDocuments.length !== 1 ||
        doc.prefix !== l.prefix ||
        doc.number !== l.number ||
        doc.numberingRangeId !== l.rangeId ||
        s.total.toFixed(2) !== l.total ||
        s.lines.map((x) => String(Number(x.quantity))).join(',') !==
          l.quantities ||
        s.payments.length !== 1 ||
        s.payments[0].amount.toFixed(2) !== l.total
      );
    });
    checks.push(
      check(
        `${name}: cada venta tiene en el servidor el número impreso, total, cantidades y pago de la caja`,
        mismatches.length === 0,
        mismatches.length === 0
          ? `${server.length} ventas idénticas`
          : `distintas: ${mismatches
              .slice(0, 3)
              .map((s) => s.id)
              .join(', ')}`,
      ),
    );

    // 4. Consecutivos del rango de esta caja: 1..N sin repetir ni saltar.
    const docs = await prisma.fiscalDocument.findMany({
      where: { numberingRangeId: numbering.rangeId },
      select: { number: true },
      orderBy: { number: 'asc' },
    });
    const numbers = docs.map((d) => d.number);
    const [cursor] = await caja.query<{ next_number: number }>(
      'SELECT next_number FROM numbering_cursor',
    );
    checks.push(
      check(
        `${name}: consecutivos del rango 1..${local.size} sin repetir ni saltar, y el cursor local en ${local.size + 1}`,
        numbers.length === local.size &&
          numbers.every((n, i) => n === i + 1) &&
          cursor?.next_number === local.size + 1,
        `documentos ${numbers.length}, primero ${numbers[0] ?? '-'}, último ${numbers.at(-1) ?? '-'}, cursor ${cursor?.next_number}`,
      ),
    );

    // 5. Stock: los movimientos de esta caja en el servidor son, uno a uno, los que envió.
    const sent = await localMovements(caja);
    const received = await prisma.inventoryMovement.findMany({
      where: { terminalId },
      select: { id: true, quantity: true },
    });
    const sameMovements =
      received.length === sent.size &&
      received.every(
        (m) => sent.get(m.id) === String(Number(m.quantity.toString())),
      );
    const units = [...local.values()].reduce(
      (sum, s) =>
        sum + s.quantities.split(',').reduce((a, q) => a + Number(q), 0),
      0,
    );
    const sum = received.reduce(
      (acc, m) => acc + Number(m.quantity.toString()),
      0,
    );
    checks.push(
      check(
        `${name}: movimientos de inventario = los enviados (por id y cantidad), suma = −unidades vendidas`,
        sameMovements && sum === -units,
        `enviados ${sent.size}, en servidor ${received.length}, suma ${sum}, vendidas ${units}`,
      ),
    );

    // 6. Estado técnico de la caja en el servidor.
    const state = await prisma.deviceSyncState.findUnique({
      where: { terminalId },
    });
    const maxSeq = Math.max(0, ...server.map((s) => Number(s.localSeq)));
    checks.push(
      check(
        `${name}: DeviceSyncState.lastPushedSeq = última localSeq`,
        Number(state?.lastPushedSeq ?? -1) === maxSeq,
        `lastPushedSeq ${state?.lastPushedSeq ?? 'sin registro'}, máxima ${maxSeq}`,
      ),
    );

    // 7. Las fallas de red se ejercitaron de verdad en esta caja.
    const f = caja.transport.faults;
    checks.push(
      check(
        `${name}: se ejercitaron respuesta perdida, lote cortado y envío duplicado simultáneo`,
        f.drop > 0 && f.partial > 0 && f.duplicate > 0,
        `perdidas ${f.drop}, cortados ${f.partial}, duplicados ${f.duplicate}, envíos ${caja.transport.pushes}`,
      ),
    );
  }

  // 8. Reinicio de una caja a mitad de la sincronización.
  const restarts = cajas.reduce((n, c) => n + c.restarts, 0);
  checks.push(
    check(
      'Se reinició una caja a mitad de la sincronización',
      restarts > 0,
      `reinicios ${restarts}`,
    ),
  );

  // 9. Nada quedó en conflicto ni rechazado; un APPLIED por venta.
  const conflicts = await prisma.syncConflict.count({
    where: { terminalId: { in: terminalIds } },
  });
  const rejections = await prisma.syncRejection.count({
    where: { terminalId: { in: terminalIds } },
  });
  checks.push(
    check(
      'Sin conflictos ni rechazos en el servidor',
      conflicts + rejections === 0,
      `conflictos ${conflicts}, rechazos ${rejections}`,
    ),
  );
  const processed = await prisma.processedEvent.groupBy({
    by: ['status'],
    where: { terminalId: { in: terminalIds } },
    _count: true,
  });
  const applied = processed.find((p) => p.status === 'APPLIED')?._count ?? 0;
  checks.push(
    check(
      'ProcessedEvent: un APPLIED por venta, nada FAILED ni REJECTED',
      applied === totalSales && processed.every((p) => p.status === 'APPLIED'),
      processed.map((p) => `${p.status} ${p._count}`).join(', ') || 'vacío',
    ),
  );

  return checks;
}
