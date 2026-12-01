// Datos de referencia de la prueba de concepto offline (docs/arquitectura.md §8):
// una sucursal, una bodega, un producto, un medio de pago y una terminal con su
// rango DIAN por caja. Ids fijos y `upsert`: correr las pruebas varias veces no
// duplica nada. Solo para pruebas y para el arnés de la simulación; no es un seed
// de producción.
import { newId } from '@mt-pos/shared-domain';
import {
  SALE_COMPLETED,
  SYNC_PROTOCOL_VERSION,
  type SaleCompletedPayload,
  type SyncEvent,
} from '@mt-pos/shared-contracts';
import type { TenantPrismaClient } from '@mt-pos/backend-tenancy';

export const POC_IDS = {
  branchId: '0193a3e0-0000-7000-8000-00000000b001',
  warehouseId: '0193a3e0-0000-7000-8000-00000000b002',
  unitId: '0193a3e0-0000-7000-8000-00000000b003',
  productId: '0193a3e0-0000-7000-8000-00000000b004',
  variantId: '0193a3e0-0000-7000-8000-00000000b005',
  paymentMethodId: '0193a3e0-0000-7000-8000-00000000b006',
  cashierId: '0193a3e0-0000-7000-8000-00000000b007',
} as const;

export async function seedReferenceData(prisma: TenantPrismaClient) {
  const ids = POC_IDS;
  await prisma.branch.upsert({
    where: { id: ids.branchId },
    update: {},
    create: { id: ids.branchId, code: 'POC-01', name: 'Sucursal de prueba' },
  });
  await prisma.warehouse.upsert({
    where: { id: ids.warehouseId },
    update: {},
    create: {
      id: ids.warehouseId,
      branchId: ids.branchId,
      name: 'Bodega principal',
      isDefault: true,
    },
  });
  await prisma.unit.upsert({
    where: { id: ids.unitId },
    update: {},
    create: { id: ids.unitId, code: 'UND', name: 'Unidad' },
  });
  await prisma.product.upsert({
    where: { id: ids.productId },
    update: {},
    create: {
      id: ids.productId,
      kind: 'STANDARD',
      name: 'Agua 600 ml',
      unitId: ids.unitId,
    },
  });
  await prisma.productVariant.upsert({
    where: { id: ids.variantId },
    update: {},
    create: {
      id: ids.variantId,
      productId: ids.productId,
      sku: 'POC-AGUA-600',
      name: 'Agua 600 ml',
      price: '2000',
      isDefault: true,
    },
  });
  await prisma.paymentMethod.upsert({
    where: { id: ids.paymentMethodId },
    update: {},
    create: {
      id: ids.paymentMethodId,
      code: 'CASH',
      name: 'Efectivo',
      type: 'CASH',
      allowsChange: true,
      opensCashDrawer: true,
    },
  });
}

export interface PocTerminal {
  readonly terminalId: string;
  readonly numberingRangeId: string;
  readonly prefix: string;
}

/** Terminal nueva con su propio rango de numeración (regla 6). */
export async function createTerminal(
  prisma: TenantPrismaClient,
  name: string,
): Promise<PocTerminal> {
  const terminalId = newId();
  const numberingRangeId = newId();
  // Prefijo único por terminal: las pruebas pueden correr muchas veces.
  const prefix = `T${terminalId.slice(-10).toUpperCase()}`;
  await prisma.terminal.create({
    data: {
      id: terminalId,
      branchId: POC_IDS.branchId,
      warehouseId: POC_IDS.warehouseId,
      name,
      kind: 'POS_DESKTOP',
    },
  });
  await prisma.numberingRange.create({
    data: {
      id: numberingRangeId,
      terminalId,
      documentType: 'POS_EQUIVALENT',
      prefix,
      resolutionNumber: 'POC-0000',
      resolutionDate: new Date('2026-01-01T05:00:00Z'),
      rangeFrom: 1,
      rangeTo: 100000,
      nextNumber: 1,
      validFrom: new Date('2026-01-01T05:00:00Z'),
      validTo: new Date('2027-12-31T05:00:00Z'),
    },
  });
  return { terminalId, numberingRangeId, prefix };
}

/**
 * Evento `SaleCompleted` de una unidad de agua a $2.000 (sin impuestos, para
 * que la prueba del protocolo no dependa del motor), pagada en efectivo.
 */
export function saleCompletedEvent(
  terminal: PocTerminal,
  localSeq: number,
  documentNumber: number,
  occurredAt = new Date(),
): SyncEvent {
  const saleId = newId();
  const payload: SaleCompletedPayload = {
    saleId,
    branchId: POC_IDS.branchId,
    channel: 'COUNTER',
    shiftId: null,
    cashierId: POC_IDS.cashierId,
    subtotal: '2000.00',
    discountTotal: '0.00',
    taxTotal: '0.00',
    total: '2000.00',
    lines: [
      {
        id: newId(),
        lineNumber: 1,
        variantId: POC_IDS.variantId,
        description: 'Agua 600 ml',
        quantity: '1',
        unitPrice: '2000.00',
        discountAmount: '0.00',
        subtotal: '2000.00',
        taxTotal: '0.00',
        total: '2000.00',
        taxes: [],
      },
    ],
    payments: [
      {
        id: newId(),
        paymentMethodId: POC_IDS.paymentMethodId,
        amount: '2000.00',
        tendered: '2000.00',
        change: '0.00',
      },
    ],
    inventoryMovements: [
      {
        id: newId(),
        warehouseId: POC_IDS.warehouseId,
        variantId: POC_IDS.variantId,
        quantity: '-1',
        unitCost: '0',
        totalCost: '0',
      },
    ],
    fiscalDocument: {
      id: newId(),
      type: 'POS_EQUIVALENT',
      numberingRangeId: terminal.numberingRangeId,
      prefix: terminal.prefix,
      number: documentNumber,
      issuedAt: occurredAt.toISOString(),
      // Marcador: el CUDE real llega con libs/shared/fiscal-co (prueba fiscal).
      uniqueCode: `POC-PENDIENTE-CUDE-${newId()}`,
      qrData: '',
      isContingency: true,
    },
  };
  return {
    eventId: newId(),
    terminalId: terminal.terminalId,
    localSeq,
    eventType: SALE_COMPLETED,
    aggregateType: 'Sale',
    aggregateId: saleId,
    payload,
    protocolVersion: SYNC_PROTOCOL_VERSION,
    occurredAt: occurredAt.toISOString(),
  };
}
