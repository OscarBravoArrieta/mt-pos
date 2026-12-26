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
import type { Prisma, TenantPrismaClient } from '@mt-pos/backend-tenancy';
import { hashPin, SYSTEM_ROLES } from '@mt-pos/shared-authz';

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

/**
 * Impuestos y productos gravados de prueba (docs/specs/motor-impuestos.md):
 * IVA 19 % y el INC a las bolsas plásticas, $70 en 2025 y $73 desde 2026.
 */
export const POC_TAX_IDS = {
  ivaTaxId: '0193a3e0-0000-7000-8000-00000000e001',
  iva19RateId: '0193a3e0-0000-7000-8000-00000000e002',
  bolsaTaxId: '0193a3e0-0000-7000-8000-00000000e003',
  bolsa2025RateId: '0193a3e0-0000-7000-8000-00000000e004',
  bolsa2026RateId: '0193a3e0-0000-7000-8000-00000000e005',
  gaseosaProductId: '0193a3e0-0000-7000-8000-00000000e006',
  gaseosaVariantId: '0193a3e0-0000-7000-8000-00000000e007',
  bolsaProductId: '0193a3e0-0000-7000-8000-00000000e008',
  bolsaVariantId: '0193a3e0-0000-7000-8000-00000000e009',
} as const;

/** Medianoche en hora de Colombia (UTC−5), como las vigencias de las tarifas. */
const colombiaMidnight = (isoDate: string) =>
  new Date(`${isoDate}T05:00:00.000Z`);

/** Requiere `seedReferenceData` (unidad). Idempotente. */
export async function seedTaxedProducts(prisma: TenantPrismaClient) {
  const ids = POC_TAX_IDS;
  await prisma.tax.upsert({
    where: { id: ids.ivaTaxId },
    update: {},
    // Códigos de tributo del anexo técnico de la DIAN: 01 IVA, 22 INC bolsas.
    create: {
      id: ids.ivaTaxId,
      code: 'IVA',
      name: 'IVA',
      kind: 'VAT',
      dianTaxCode: '01',
    },
  });
  await prisma.tax.upsert({
    where: { id: ids.bolsaTaxId },
    update: {},
    create: {
      id: ids.bolsaTaxId,
      code: 'INC_BOLSA',
      name: 'INC bolsas plásticas',
      kind: 'CONSUMPTION',
      dianTaxCode: '22',
    },
  });
  await prisma.taxRate.upsert({
    where: { id: ids.iva19RateId },
    update: {},
    create: {
      id: ids.iva19RateId,
      taxId: ids.ivaTaxId,
      name: 'IVA 19 %',
      calculation: 'PERCENT',
      rate: '19',
      seriesCode: 'IVA_19',
      validFrom: colombiaMidnight('2017-01-01'),
    },
  });
  await prisma.taxRate.upsert({
    where: { id: ids.bolsa2025RateId },
    update: {},
    create: {
      id: ids.bolsa2025RateId,
      taxId: ids.bolsaTaxId,
      name: 'INC bolsa 2025',
      calculation: 'PER_UNIT',
      amountPerUnit: '70',
      unitBasis: 'unidad',
      seriesCode: 'INC_BOLSA',
      validFrom: colombiaMidnight('2025-01-01'),
      validTo: colombiaMidnight('2026-01-01'),
    },
  });
  await prisma.taxRate.upsert({
    where: { id: ids.bolsa2026RateId },
    update: {},
    create: {
      id: ids.bolsa2026RateId,
      taxId: ids.bolsaTaxId,
      name: 'INC bolsa 2026',
      calculation: 'PER_UNIT',
      amountPerUnit: '73',
      unitBasis: 'unidad',
      seriesCode: 'INC_BOLSA',
      validFrom: colombiaMidnight('2026-01-01'),
    },
  });
  // Gaseosa: $2.380 con IVA 19 % incluido (caso 1 de la spec).
  await prisma.product.upsert({
    where: { id: ids.gaseosaProductId },
    update: {},
    create: {
      id: ids.gaseosaProductId,
      kind: 'STANDARD',
      name: 'Gaseosa 400 ml',
      unitId: POC_IDS.unitId,
    },
  });
  await prisma.productVariant.upsert({
    where: { id: ids.gaseosaVariantId },
    update: {},
    create: {
      id: ids.gaseosaVariantId,
      productId: ids.gaseosaProductId,
      sku: 'POC-GASEOSA-400',
      name: 'Gaseosa 400 ml',
      price: '2380',
      isDefault: true,
    },
  });
  // Bolsa: $73 con el INC incluido; apunta a la tarifa de 2025 de su serie
  // (caso 12): en 2026 se cobra la versión de $73.
  await prisma.product.upsert({
    where: { id: ids.bolsaProductId },
    update: {},
    create: {
      id: ids.bolsaProductId,
      kind: 'STANDARD',
      name: 'Bolsa plástica',
      unitId: POC_IDS.unitId,
    },
  });
  await prisma.productVariant.upsert({
    where: { id: ids.bolsaVariantId },
    update: {},
    create: {
      id: ids.bolsaVariantId,
      productId: ids.bolsaProductId,
      sku: 'POC-BOLSA',
      name: 'Bolsa plástica',
      price: '73',
      isDefault: true,
    },
  });
  for (const [productId, taxId, rateId] of [
    [ids.gaseosaProductId, ids.ivaTaxId, ids.iva19RateId],
    [ids.bolsaProductId, ids.bolsaTaxId, ids.bolsa2025RateId],
  ] as const) {
    await prisma.productTax.upsert({
      where: { productId_taxId: { productId, taxId } },
      update: {},
      create: { productId, taxId, rateId },
    });
  }
}

/**
 * Códigos de barras de la prueba (docs/arquitectura.md §3): el agua con su
 * EAN-13 y su paca x6, y tomate pesable con el PLU 01234 de la báscula. La
 * sucursal no tiene formatos de etiqueta: la caja usa el de por defecto.
 */
export const POC_BARCODE_IDS = {
  aguaEanId: '0193a3e0-0000-7000-8000-00000000f001',
  aguaPackId: '0193a3e0-0000-7000-8000-00000000f002',
  tomateProductId: '0193a3e0-0000-7000-8000-00000000f003',
  tomateVariantId: '0193a3e0-0000-7000-8000-00000000f004',
  tomatePluId: '0193a3e0-0000-7000-8000-00000000f005',
} as const;

export const POC_BARCODES = {
  aguaEan: '7702004003508',
  aguaPack: '17702004003505',
  tomatePlu: '01234',
  /** Etiqueta de báscula por defecto: 2 0 01234 01250 8 → 1,250 kg. */
  tomateLabel: '2001234012508',
} as const;

/** Requiere `seedReferenceData` (sucursal y agua). Idempotente. */
export async function seedBarcodes(prisma: TenantPrismaClient) {
  const ids = POC_BARCODE_IDS;
  const kg = await prisma.unit.upsert({
    where: { code: 'KG' },
    update: {},
    create: { code: 'KG', name: 'Kilogramo' },
  });
  await prisma.product.upsert({
    where: { id: ids.tomateProductId },
    update: {},
    create: {
      id: ids.tomateProductId,
      kind: 'STANDARD',
      name: 'Tomate chonto',
      unitId: kg.id,
      isWeighed: true,
    },
  });
  await prisma.productVariant.upsert({
    where: { id: ids.tomateVariantId },
    update: {},
    create: {
      id: ids.tomateVariantId,
      productId: ids.tomateProductId,
      sku: 'POC-TOMATE-KG',
      name: 'Tomate chonto',
      price: '4980',
      isDefault: true,
    },
  });
  for (const [id, variantId, code, kind, packQuantity] of [
    [ids.aguaEanId, POC_IDS.variantId, POC_BARCODES.aguaEan, 'EAN13', '1'],
    [ids.aguaPackId, POC_IDS.variantId, POC_BARCODES.aguaPack, 'INTERNAL', '6'],
    [
      ids.tomatePluId,
      ids.tomateVariantId,
      POC_BARCODES.tomatePlu,
      'SCALE_PLU',
      '1',
    ],
  ] as const) {
    await prisma.barcode.upsert({
      where: { id },
      update: {},
      create: { id, variantId, code, kind, packQuantity },
    });
  }
}

/**
 * Cajero de la prueba (docs/arquitectura.md §5, «Usuarios con PIN en la
 * caja»): el `cashierId` de las ventas como `User` del comercio, con el rol
 * de sistema `cajero` y un PIN conocido. Solo para pruebas.
 */
export const POC_CASHIER_PIN = '482913';

/** Requiere nada más. Idempotente; el PIN se vuelve a poner en cada corrida. */
export async function seedCashier(prisma: TenantPrismaClient) {
  const role = await prisma.role.upsert({
    where: { name: 'cajero' },
    update: { deletedAt: null },
    create: {
      name: 'cajero',
      isSystem: true,
      rules: SYSTEM_ROLES.cajero as unknown as Prisma.InputJsonValue,
    },
    select: { id: true },
  });
  await prisma.user.upsert({
    where: { id: POC_IDS.cashierId },
    update: { active: true, deletedAt: null },
    create: { id: POC_IDS.cashierId, name: 'Cajera de prueba' },
  });
  // Siempre un hash nuevo: una prueba puede haberlo borrado o cambiado.
  await prisma.user.update({
    where: { id: POC_IDS.cashierId },
    data: { pinHash: await hashPin(POC_CASHIER_PIN) },
  });
  // `branchId` nulo: el UNIQUE no lo cubre (NULL distinto de NULL).
  const existing = await prisma.userRole.findFirst({
    where: { userId: POC_IDS.cashierId, roleId: role.id, branchId: null },
    select: { id: true },
  });
  if (!existing) {
    await prisma.userRole.create({
      data: { userId: POC_IDS.cashierId, roleId: role.id, branchId: null },
    });
  }
  return { cajeroRoleId: role.id };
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
