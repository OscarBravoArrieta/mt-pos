import {
  SALE_COMPLETED,
  type SaleCompletedFiscalDocument,
  type SaleCompletedLine,
  type SaleCompletedMovement,
  type SaleCompletedPayload,
  type SaleCompletedPayment,
  type SaleCompletedTax,
  type SaleCompletedTaxKind,
  type SyncEvent,
} from '@mt-pos/shared-contracts';
import type { Prisma } from '@mt-pos/backend-tenancy';
import { isUuid, isUuidV7 } from '@mt-pos/shared-domain';
import {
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
 * Los campos se copian uno por uno (nunca se propaga el objeto del payload):
 * un campo opcional nuevo de una caja más reciente no rompe la escritura.
 */
export class SaleCompletedHandler implements SyncEventHandler {
  readonly eventType = SALE_COMPLETED;
  readonly protocolVersions = [1] as const;

  async apply(tx: TxClient, event: SyncEvent, receivedAt: Date): Promise<void> {
    const p = parsePayload(event);
    const occurredAt = new Date(event.occurredAt);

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
    await applyFiscalDocument(tx, event, p);
  }
}

async function applyFiscalDocument(
  tx: TxClient,
  event: SyncEvent,
  p: SaleCompletedPayload,
): Promise<void> {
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
    rate: optDecimal(t, 'rate', path),
    amountPerUnit: optDecimal(t, 'amountPerUnit', path),
    base: decimal(t, 'base', path),
    taxableUnits: optDecimal(t, 'taxableUnits', path),
    amount: decimal(t, 'amount', path),
    kind: optTaxKind(t, path),
    dianTaxCode: t['dianTaxCode'] == null ? null : str(t, 'dianTaxCode', path),
  };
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
    taxTotal: decimal(l, 'taxTotal', path),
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
    quantity: decimal(m, 'quantity', path),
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
    taxTotal: decimal(p, 'taxTotal', 'payload'),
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
