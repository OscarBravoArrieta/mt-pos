import {
  SALE_COMPLETED,
  type SaleCompletedFiscalDocument,
  type SaleCompletedLine,
  type SaleCompletedMovement,
  type SaleCompletedPayload,
  type SaleCompletedPayment,
  type SaleCompletedTax,
  type SaleCompletedTaxCalculation,
  type SaleCompletedTaxKind,
  type SyncEvent,
} from '@mt-pos/shared-contracts';
import { Prisma } from '@mt-pos/backend-tenancy';
import { isUuid, isUuidV7 } from '@mt-pos/shared-domain';
import {
  ConflictEventError,
  RejectEventError,
  type SyncEventHandler,
  type TxClient,
} from '../event-handler';
import { applyStockMovements } from '../stock/stock-balance';

/**
 * Aplica `SaleCompleted`: la venta, sus líneas con la copia de los impuestos,
 * los pagos, los movimientos de inventario con su saldo (regla 5) y el
 * documento fiscal con el consecutivo que tomó la caja (regla 6). Todo con los
 * ids nacidos en la caja (regla 3) y sin recalcular nada: los valores son los
 * que la caja cobró.
 *
 * **Consecutivo repetido** (decidido el 1 dic 2026): la venta, los pagos y el
 * inventario se aplican igual, porque la venta ocurrió y el stock debe seguir
 * siendo la suma real de movimientos. Solo el documento fiscal no se crea: queda
 * como incidencia en `SyncConflict` para revisión fiscal antes de la DIAN.
 *
 * **Impuestos que no cuadran** (decidido el 19 dic 2026): el servidor no
 * recalcula, pero revisa la copia de la caja contra sus propias sumas y contra
 * el `Tax` y el `TaxRate` que nombra (clase, código DIAN, tarifa, cálculo,
 * unidad y vigencia en `occurredAt`). Lo que no cuadra no frena la venta, que
 * ya ocurrió: queda como incidencia en la misma fila de `SyncConflict`. Lo que
 * no puede ser una copia de la caja (negativos, más decimales que la columna)
 * sí se rechaza: Postgres lo redondearía sin avisar.
 *
 * **Venta que ya existe** (decidido el 22 dic 2026, revisión del PR #35): un
 * `saleId` que ya llegó con otro evento es CONFLICT `SALE_ID_EXISTS`, sin
 * reintentos y sin escribir nada. Pasa si una caja con la base cambiada
 * (respaldo restaurado, base nueva) repite un cobro con el `saleId` que la
 * pantalla guardó: es un posible doble cobro y va a revisión.
 *
 * Los campos se copian uno por uno (nunca se propaga el objeto del payload):
 * un campo opcional nuevo de una caja más reciente no rompe la escritura.
 */
export class SaleCompletedHandler implements SyncEventHandler {
  readonly eventType = SALE_COMPLETED;
  readonly protocolVersions = [1] as const;
  readonly appliesWithoutShift = true;

  async apply(tx: TxClient, event: SyncEvent, receivedAt: Date): Promise<void> {
    const p = parsePayload(event);
    const occurredAt = new Date(event.occurredAt);

    // Antes de crear: así el choque se informa como venta repetida y no como
    // una llave única genérica que se reintenta.
    const taken = await tx.sale.findUnique({
      where: { id: p.saleId },
      select: { terminalId: true, localSeq: true },
    });
    if (taken) {
      throw new ConflictEventError(
        'SALE_ID_EXISTS',
        `La venta ${p.saleId} ya existe: la registró la terminal ${taken.terminalId} con localSeq ${taken.localSeq}; posible doble cobro`,
      );
    }

    await tx.sale.create({
      data: {
        id: p.saleId,
        channel: p.channel,
        branchId: p.branchId,
        terminalId: event.terminalId,
        shiftId: p.shiftId,
        cashierId: p.cashierId,
        subtotal: p.subtotal,
        discountTotal: p.discountTotal,
        taxTotal: p.taxTotal,
        total: p.total,
        localSeq: BigInt(event.localSeq),
        occurredAt,
        receivedAt,
      },
    });
    await tx.saleLine.createMany({
      data: p.lines.map((l) => ({
        id: l.id,
        saleId: p.saleId,
        lineNumber: l.lineNumber,
        variantId: l.variantId,
        description: l.description,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        discountAmount: l.discountAmount,
        subtotal: l.subtotal,
        taxTotal: l.taxTotal,
        total: l.total,
      })),
    });
    const taxes = p.lines.flatMap((l) =>
      l.taxes.map((t) => ({
        id: t.id,
        lineId: l.id,
        taxId: t.taxId,
        rate: t.rate,
        amountPerUnit: t.amountPerUnit,
        base: t.base,
        taxableUnits: t.taxableUnits,
        amount: t.amount,
        kind: t.kind ?? null,
        dianTaxCode: t.dianTaxCode ?? null,
        rateId: t.rateId ?? null,
        calculation: t.calculation ?? null,
        unitBasis: t.unitBasis ?? null,
      })),
    );
    if (taxes.length > 0) {
      await tx.saleLineTax.createMany({ data: taxes });
    }
    await tx.salePayment.createMany({
      data: p.payments.map((pay) => ({
        id: pay.id,
        saleId: p.saleId,
        paymentMethodId: pay.paymentMethodId,
        amount: pay.amount,
        tendered: pay.tendered,
        change: pay.change,
      })),
    });
    if (p.inventoryMovements.length > 0) {
      await tx.inventoryMovement.createMany({
        data: p.inventoryMovements.map((m) => ({
          id: m.id,
          warehouseId: m.warehouseId,
          variantId: m.variantId,
          quantity: m.quantity,
          unitCost: m.unitCost,
          totalCost: m.totalCost,
          type: 'SALE' as const,
          sourceType: 'SALE' as const,
          sourceId: p.saleId,
          terminalId: event.terminalId,
          userId: p.cashierId,
          occurredAt,
          receivedAt,
        })),
      });
      // El saldo se materializa en la misma transacción (regla 5).
      await applyStockMovements(
        tx,
        p.inventoryMovements.map((m) => ({
          warehouseId: m.warehouseId,
          variantId: m.variantId,
          lotId: null,
          quantity: m.quantity,
          occurredAt,
        })),
      );
    }
    const incidents = [
      ...(await applyFiscalDocument(tx, event, p)),
      ...(await auditTaxes(tx, p, occurredAt)),
    ];
    if (incidents.length > 0) {
      await tx.syncConflict.createMany({
        data: [
          {
            eventId: event.eventId,
            terminalId: event.terminalId,
            localSeq: BigInt(event.localSeq),
            eventType: event.eventType,
            reason: incidents.join(' '),
            event: event as unknown as Prisma.InputJsonValue,
          },
        ],
        skipDuplicates: true,
      });
    }
  }
}

/** Crea el documento fiscal; devuelve sus incidencias. */
async function applyFiscalDocument(
  tx: TxClient,
  event: SyncEvent,
  p: SaleCompletedPayload,
): Promise<string[]> {
  const doc = p.fiscalDocument;
  const incidents: string[] = [];

  const existing = await tx.fiscalDocument.findUnique({
    where: {
      type_prefix_number: {
        type: doc.type,
        prefix: doc.prefix,
        number: doc.number,
      },
    },
    select: { id: true, saleId: true },
  });
  if (existing) {
    incidents.push(
      `FISCAL: consecutivo repetido ${doc.prefix}${doc.number}; ya lo usa el documento ${existing.id} (venta ${existing.saleId ?? 'sin venta'}). La venta ${p.saleId} se aplicó sin documento fiscal.`,
    );
  }
  if (doc.numberingRangeId) {
    const range = await tx.numberingRange.findUnique({
      where: { id: doc.numberingRangeId },
      select: { terminalId: true },
    });
    if (range?.terminalId && range.terminalId !== event.terminalId) {
      incidents.push(
        `FISCAL: el rango ${doc.numberingRangeId} es de la terminal ${range.terminalId}, no de ${event.terminalId}.`,
      );
    }
  }

  if (!existing) {
    await tx.fiscalDocument.create({
      data: {
        id: doc.id,
        type: doc.type,
        saleId: p.saleId,
        numberingRangeId: doc.numberingRangeId,
        prefix: doc.prefix,
        number: doc.number,
        issuedAt: new Date(doc.issuedAt),
        uniqueCode: doc.uniqueCode,
        qrData: doc.qrData,
        isContingency: doc.isContingency,
      },
    });
  }
  return incidents;
}

/**
 * Revisa la copia de impuestos de la caja sin recalcularla (spec del motor de
 * impuestos §3). Devuelve las incidencias; nunca rechaza.
 */
async function auditTaxes(
  tx: TxClient,
  p: SaleCompletedPayload,
  occurredAt: Date,
): Promise<string[]> {
  const incidents: string[] = [];
  const zero = new Prisma.Decimal(0);

  for (const l of p.lines) {
    const sum = l.taxes.reduce((acc, t) => acc.plus(t.amount), zero);
    if (!sum.equals(l.taxTotal)) {
      incidents.push(
        `IMPUESTOS: la línea ${l.lineNumber} declara taxTotal ${l.taxTotal}, pero sus impuestos suman ${sum.toFixed(2)}.`,
      );
    }
  }
  const linesSum = p.lines.reduce((acc, l) => acc.plus(l.taxTotal), zero);
  if (!linesSum.equals(p.taxTotal)) {
    incidents.push(
      `IMPUESTOS: la venta declara taxTotal ${p.taxTotal}, pero sus líneas suman ${linesSum.toFixed(2)}.`,
    );
  }

  const applied = p.lines.flatMap((l) => l.taxes.map((t) => ({ l, t })));
  if (applied.length === 0) return incidents;
  const taxIds = [...new Set(applied.map(({ t }) => t.taxId))];
  const rateIds = [
    ...new Set(applied.flatMap(({ t }) => (t.rateId ? [t.rateId] : []))),
  ];
  const [taxes, rates] = await Promise.all([
    tx.tax.findMany({
      where: { id: { in: taxIds } },
      select: { id: true, kind: true, dianTaxCode: true },
    }),
    rateIds.length === 0
      ? Promise.resolve([])
      : tx.taxRate.findMany({
          where: { id: { in: rateIds } },
          select: {
            id: true,
            taxId: true,
            calculation: true,
            rate: true,
            amountPerUnit: true,
            unitBasis: true,
            validFrom: true,
            validTo: true,
          },
        }),
  ]);
  const taxById = new Map(taxes.map((t) => [t.id, t]));
  const rateById = new Map(rates.map((r) => [r.id, r]));

  for (const { l, t } of applied) {
    const at = `IMPUESTOS: línea ${l.lineNumber}, impuesto ${t.id}:`;
    const tax = taxById.get(t.taxId);
    if (tax && t.kind && t.kind !== tax.kind) {
      incidents.push(`${at} clase ${t.kind}, pero el impuesto es ${tax.kind}.`);
    }
    if (tax && t.dianTaxCode != null && t.dianTaxCode !== tax.dianTaxCode) {
      incidents.push(
        `${at} código DIAN ${t.dianTaxCode}, pero el impuesto tiene ${tax.dianTaxCode}.`,
      );
    }
    if (!t.rateId) continue;
    const rate = rateById.get(t.rateId);
    if (!rate) {
      incidents.push(`${at} la tarifa ${t.rateId} no existe en el servidor.`);
      continue;
    }
    if (rate.taxId !== t.taxId) {
      incidents.push(
        `${at} la tarifa ${t.rateId} es del impuesto ${rate.taxId}, no de ${t.taxId}.`,
      );
    }
    if (t.calculation && t.calculation !== rate.calculation) {
      incidents.push(
        `${at} cálculo ${t.calculation}, pero la tarifa es ${rate.calculation}.`,
      );
    }
    if (!sameDecimal(t.rate, rate.rate)) {
      incidents.push(
        `${at} tarifa ${t.rate ?? 'vacía'}, pero la versión ${t.rateId} tiene ${rate.rate?.toString() ?? 'vacía'}.`,
      );
    }
    if (!sameDecimal(t.amountPerUnit, rate.amountPerUnit)) {
      incidents.push(
        `${at} valor por unidad ${t.amountPerUnit ?? 'vacío'}, pero la versión ${t.rateId} tiene ${rate.amountPerUnit?.toString() ?? 'vacío'}.`,
      );
    }
    if (t.unitBasis !== undefined && (t.unitBasis ?? null) !== rate.unitBasis) {
      incidents.push(
        `${at} unidad ${t.unitBasis || 'vacía'}, pero la versión ${t.rateId} tiene ${rate.unitBasis || 'vacía'}.`,
      );
    }
    if (
      occurredAt < rate.validFrom ||
      (rate.validTo !== null && occurredAt >= rate.validTo)
    ) {
      incidents.push(
        `${at} la tarifa ${t.rateId} no estaba vigente el ${occurredAt.toISOString()}.`,
      );
    }
  }
  return incidents;
}

/** Igualdad de decimales de la caja (texto) y de la base; vacío solo con vacío. */
function sameDecimal(
  fromCaja: string | null,
  stored: Prisma.Decimal | null,
): boolean {
  if (fromCaja === null || stored === null) return fromCaja === stored;
  return stored.equals(fromCaja);
}

// --- Validación del payload -------------------------------------------------
// Solo forma y tipos: lo mínimo para no escribir basura ni dejar el evento
// rebotando en FAILED por un dato que nunca va a cambiar. No recalcula montos.

const DECIMAL = /^-?\d+(\.\d+)?$/;

function invalid(detail: string): never {
  throw new RejectEventError('INVALID_PAYLOAD', `SaleCompleted: ${detail}`);
}

function obj(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    invalid(`${path} no es un objeto`);
  }
  return value as Record<string, unknown>;
}

function arr(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) invalid(`${path} no es una lista`);
  return value;
}

function str(o: Record<string, unknown>, key: string, path: string): string {
  const v = o[key];
  if (typeof v !== 'string' || v.trim() === '')
    invalid(`${path}.${key} vacío o no es texto`);
  return v;
}

function decimal(
  o: Record<string, unknown>,
  key: string,
  path: string,
): string {
  const v = str(o, key, path);
  if (!DECIMAL.test(v)) invalid(`${path}.${key} no es un decimal`);
  return v;
}

function optDecimal(
  o: Record<string, unknown>,
  key: string,
  path: string,
): string | null {
  return o[key] == null ? null : decimal(o, key, path);
}

/**
 * Decimal sin signo con a lo sumo `scale` decimales, la escala de su columna:
 * 2 para dinero, 4 para tarifas y unidades. Así lo manda la caja; otra cosa
 * Postgres la redondearía sin avisar.
 */
function scaled(
  o: Record<string, unknown>,
  key: string,
  path: string,
  scale: 2 | 4,
): string {
  const v = decimal(o, key, path);
  if (v.startsWith('-')) invalid(`${path}.${key} es negativo`);
  if ((v.split('.')[1]?.length ?? 0) > scale)
    invalid(`${path}.${key} tiene más de ${scale} decimales`);
  return v;
}

/**
 * Cantidad de un movimiento de venta: sale de la bodega, así que es negativa,
 * y con a lo sumo 4 decimales, la escala de `InventoryMovement.quantity`.
 * Una positiva subiría el stock; con más decimales, Postgres la redondearía
 * sin avisar (revisión del PR #33).
 */
function saleOutflow(
  o: Record<string, unknown>,
  key: string,
  path: string,
): string {
  const v = decimal(o, key, path);
  if (!v.startsWith('-') || /^-0*(\.0*)?$/.test(v)) {
    invalid(`${path}.${key} debe ser negativa: una venta saca de la bodega`);
  }
  if ((v.split('.')[1]?.length ?? 0) > 4)
    invalid(`${path}.${key} tiene más de 4 decimales`);
  return v;
}

function optScaled(
  o: Record<string, unknown>,
  key: string,
  path: string,
  scale: 2 | 4,
): string | null {
  return o[key] == null ? null : scaled(o, key, path, scale);
}

function bornInCaja(
  o: Record<string, unknown>,
  key: string,
  path: string,
): string {
  const v = str(o, key, path);
  if (!isUuidV7(v)) invalid(`${path}.${key} no es un UUIDv7 (regla 3)`);
  return v;
}

function ref(o: Record<string, unknown>, key: string, path: string): string {
  const v = str(o, key, path);
  if (!isUuid(v)) invalid(`${path}.${key} no es un UUID`);
  return v;
}

function optRef(
  o: Record<string, unknown>,
  key: string,
  path: string,
): string | null {
  return o[key] == null ? null : ref(o, key, path);
}

function isoDate(
  o: Record<string, unknown>,
  key: string,
  path: string,
): string {
  const v = str(o, key, path);
  if (Number.isNaN(Date.parse(v)))
    invalid(`${path}.${key} no es una fecha ISO 8601`);
  return v;
}

function int(o: Record<string, unknown>, key: string, path: string): number {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isInteger(v))
    invalid(`${path}.${key} no es un entero`);
  return v;
}

function parseTax(value: unknown, path: string): SaleCompletedTax {
  const t = obj(value, path);
  return {
    id: bornInCaja(t, 'id', path),
    taxId: ref(t, 'taxId', path),
    rate: optScaled(t, 'rate', path, 4),
    amountPerUnit: optScaled(t, 'amountPerUnit', path, 4),
    base: scaled(t, 'base', path, 2),
    taxableUnits: optScaled(t, 'taxableUnits', path, 4),
    amount: scaled(t, 'amount', path, 2),
    kind: optTaxKind(t, path),
    dianTaxCode:
      t['dianTaxCode'] == null ? null : copiedText(t, 'dianTaxCode', path),
    rateId: t['rateId'] == null ? undefined : ref(t, 'rateId', path),
    calculation: optTaxCalculation(t, path),
    // Ausente (caja anterior) no se revisa; null sí: «sin unidad».
    unitBasis:
      t['unitBasis'] === undefined
        ? undefined
        : t['unitBasis'] === null
          ? null
          : copiedText(t, 'unitBasis', path),
  };
}

/**
 * Texto copiado de un dato maestro (código DIAN, unidad): cualquier texto,
 * también vacío, porque la caja lo copia tal como lo recibió. Si no cuadra con
 * el servidor queda como incidencia; rechazarlo perdería una venta que ocurrió.
 */
function copiedText(
  o: Record<string, unknown>,
  key: string,
  path: string,
): string {
  const v = o[key];
  if (typeof v !== 'string') invalid(`${path}.${key} no es texto`);
  return v;
}

/** Cálculo de la tarifa: opcional (cajas anteriores), pero si llega, conocido. */
function optTaxCalculation(
  t: Record<string, unknown>,
  path: string,
): SaleCompletedTaxCalculation | undefined {
  if (t['calculation'] == null) return undefined;
  const v = str(t, 'calculation', path);
  if (v !== 'PERCENT' && v !== 'PER_UNIT')
    invalid(`${path}.calculation no es un cálculo conocido`);
  return v;
}

const TAX_KINDS: readonly SaleCompletedTaxKind[] = [
  'VAT',
  'CONSUMPTION',
  'HEALTHY',
  'WITHHOLDING',
  'OTHER',
];

/** Clase del tributo: opcional (cajas anteriores), pero si llega, conocida. */
function optTaxKind(
  t: Record<string, unknown>,
  path: string,
): SaleCompletedTaxKind | undefined {
  if (t['kind'] == null) return undefined;
  const v = str(t, 'kind', path);
  if (!(TAX_KINDS as readonly string[]).includes(v))
    invalid(`${path}.kind no es una clase de impuesto conocida`);
  return v as SaleCompletedTaxKind;
}

function parseLine(value: unknown, path: string): SaleCompletedLine {
  const l = obj(value, path);
  return {
    id: bornInCaja(l, 'id', path),
    lineNumber: int(l, 'lineNumber', path),
    variantId: ref(l, 'variantId', path),
    description: str(l, 'description', path),
    quantity: decimal(l, 'quantity', path),
    unitPrice: decimal(l, 'unitPrice', path),
    discountAmount:
      l['discountAmount'] == null ? '0' : decimal(l, 'discountAmount', path),
    subtotal: decimal(l, 'subtotal', path),
    taxTotal: scaled(l, 'taxTotal', path, 2),
    total: decimal(l, 'total', path),
    taxes: arr(l['taxes'] ?? [], `${path}.taxes`).map((t, i) =>
      parseTax(t, `${path}.taxes[${i}]`),
    ),
  };
}

function parsePayment(value: unknown, path: string): SaleCompletedPayment {
  const pay = obj(value, path);
  return {
    id: bornInCaja(pay, 'id', path),
    paymentMethodId: ref(pay, 'paymentMethodId', path),
    amount: decimal(pay, 'amount', path),
    tendered: optDecimal(pay, 'tendered', path),
    change: optDecimal(pay, 'change', path),
  };
}

function parseMovement(value: unknown, path: string): SaleCompletedMovement {
  const m = obj(value, path);
  return {
    id: bornInCaja(m, 'id', path),
    warehouseId: ref(m, 'warehouseId', path),
    variantId: ref(m, 'variantId', path),
    quantity: saleOutflow(m, 'quantity', path),
    unitCost: decimal(m, 'unitCost', path),
    totalCost: decimal(m, 'totalCost', path),
  };
}

function parseFiscalDocument(
  value: unknown,
  path: string,
): SaleCompletedFiscalDocument {
  const d = obj(value, path);
  const type = d['type'];
  if (type !== 'POS_EQUIVALENT' && type !== 'INVOICE')
    invalid(`${path}.type desconocido`);
  return {
    id: bornInCaja(d, 'id', path),
    type,
    numberingRangeId: optRef(d, 'numberingRangeId', path),
    prefix: str(d, 'prefix', path),
    number: int(d, 'number', path),
    issuedAt: isoDate(d, 'issuedAt', path),
    uniqueCode: str(d, 'uniqueCode', path),
    qrData: typeof d['qrData'] === 'string' ? d['qrData'] : '',
    isContingency: d['isContingency'] === true,
  };
}

function parsePayload(event: SyncEvent): SaleCompletedPayload {
  const p = obj(event.payload, 'payload');
  if (Number.isNaN(Date.parse(event.occurredAt)))
    invalid('occurredAt no es una fecha ISO 8601');
  if (p['channel'] !== 'COUNTER') invalid('payload.channel debe ser COUNTER');
  const saleId = bornInCaja(p, 'saleId', 'payload');
  if (saleId !== event.aggregateId)
    invalid('payload.saleId no coincide con aggregateId');
  const lines = arr(p['lines'], 'payload.lines').map((l, i) =>
    parseLine(l, `lines[${i}]`),
  );
  if (lines.length === 0) invalid('sin líneas');
  return {
    saleId,
    branchId: ref(p, 'branchId', 'payload'),
    channel: 'COUNTER',
    shiftId: optRef(p, 'shiftId', 'payload'),
    cashierId: ref(p, 'cashierId', 'payload'),
    subtotal: decimal(p, 'subtotal', 'payload'),
    discountTotal:
      p['discountTotal'] == null ? '0' : decimal(p, 'discountTotal', 'payload'),
    taxTotal: scaled(p, 'taxTotal', 'payload', 2),
    total: decimal(p, 'total', 'payload'),
    lines,
    payments: arr(p['payments'], 'payload.payments').map((x, i) =>
      parsePayment(x, `payments[${i}]`),
    ),
    inventoryMovements: arr(
      p['inventoryMovements'],
      'payload.inventoryMovements',
    ).map((x, i) => parseMovement(x, `inventoryMovements[${i}]`)),
    fiscalDocument: parseFiscalDocument(p['fiscalDocument'], 'fiscalDocument'),
  };
}
