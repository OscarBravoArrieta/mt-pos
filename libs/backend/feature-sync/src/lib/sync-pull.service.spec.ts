// Pruebas de integración de syncPull contra una base real del cliente, con
// la migración de la bitácora (triggers de ChangeLog) aplicada. Se saltan si
// no hay TENANT_DATABASE_URL (por ejemplo en el CI, sin secretos) o si esa
// base aún no tiene la migración 20261211150000_change_log_triggers; en ese
// caso lo avisan en la salida. Las de impuestos necesitan además la migración
// 20261212150000_change_log_taxes, y las de códigos de barras las migraciones
// 20261214150000_scale_label_format y 20261214150100_change_log_barcodes, y
// las de usuarios la migración 20261214170000_change_log_users.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { BadRequestException } from '@nestjs/common';
import {
  EnvSingleTenantResolver,
  POC_TENANT_ID,
  TenantPrismaService,
  type TenantPrismaClient,
} from '@mt-pos/backend-tenancy';
import type { SyncChange, SyncPullResponse } from '@mt-pos/shared-contracts';
import { verifyPin } from '@mt-pos/shared-authz';
import { newId } from '@mt-pos/shared-domain';
import type { ClsService } from 'nestjs-cls';
import {
  POC_BARCODES,
  POC_BARCODE_IDS,
  POC_CASHIER_PIN,
  POC_IDS,
  POC_TAX_IDS,
  createTerminal,
  seedBarcodes,
  seedCashier,
  seedReferenceData,
  seedTaxedProducts,
  type PocTerminal,
} from '../testing/poc-fixtures';
import { SyncPullService } from './sync-pull.service';

const envFile = join(import.meta.dirname, '../../../../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
const hasDatabase = Boolean(process.env['TENANT_DATABASE_URL']);

/** ¿Qué triggers de la bitácora tiene ya la base de prueba? */
async function changeLogTriggers(): Promise<{
  base: boolean;
  taxes: boolean;
  barcodes: boolean;
  users: boolean;
}> {
  const cls = { get: () => POC_TENANT_ID } as unknown as ClsService;
  const probe = new TenantPrismaService(
    cls,
    new EnvSingleTenantResolver(process.env),
  );
  try {
    const prisma = await probe.clientFor(POC_TENANT_ID);
    const rows = await prisma.$queryRaw<{ tgname: string }[]>`
      SELECT tgname FROM pg_trigger
      WHERE tgname IN ('ProductVariant_change_log', 'ProductTax_change_log',
                       'Barcode_change_log', 'User_change_log')`;
    const names = new Set(rows.map((r) => r.tgname));
    return {
      base: names.has('ProductVariant_change_log'),
      taxes: names.has('ProductTax_change_log'),
      barcodes: names.has('Barcode_change_log'),
      users: names.has('User_change_log'),
    };
  } finally {
    await probe.onModuleDestroy();
  }
}

const triggers = hasDatabase
  ? await changeLogTriggers()
  : { base: false, taxes: false, barcodes: false, users: false };
const migrated = triggers.base;
if (hasDatabase && !migrated) {
  console.warn(
    'syncPull: se saltan las pruebas de integración; falta aplicar la migración 20261211150000_change_log_triggers a la base de TENANT_DATABASE_URL.',
  );
} else if (hasDatabase && !triggers.taxes) {
  console.warn(
    'syncPull: se saltan las pruebas de impuestos; falta aplicar la migración 20261212150000_change_log_taxes a la base de TENANT_DATABASE_URL.',
  );
}
if (hasDatabase && migrated && !triggers.users) {
  console.warn(
    'syncPull: se saltan las pruebas de usuarios; falta la migración 20261214170000_change_log_users en la base de TENANT_DATABASE_URL.',
  );
}
if (hasDatabase && migrated && !triggers.barcodes) {
  console.warn(
    'syncPull: se saltan las pruebas de códigos de barras; faltan las migraciones 20261214150000_scale_label_format y 20261214150100_change_log_barcodes en la base de TENANT_DATABASE_URL.',
  );
}

describe.skipIf(!migrated)('syncPull contra la base real', () => {
  const cls = { get: () => POC_TENANT_ID } as unknown as ClsService;
  const tenantPrisma = new TenantPrismaService(
    cls,
    new EnvSingleTenantResolver(process.env),
  );
  let prisma: TenantPrismaClient;
  let service: SyncPullService;
  let terminal: PocTerminal;
  let other: PocTerminal;
  let cajeroRoleId: string;
  /** Versión antes de que esta prueba creara sus terminales. */
  let startVersion: string;

  /** Todas las páginas desde `since`, como la caja. */
  async function pullAll(
    terminalId: string,
    since: string,
    limit = 500,
  ): Promise<{ changes: SyncChange[]; toVersion: string; pages: number }> {
    const changes: SyncChange[] = [];
    let page: SyncPullResponse;
    let pages = 0;
    do {
      page = await service.pull({ terminalId, sinceVersion: since, limit });
      changes.push(...page.changes);
      since = page.toVersion;
      pages++;
    } while (page.hasMore);
    return { changes, toVersion: since, pages };
  }

  const latestVersion = async () =>
    (
      await prisma.changeLog.aggregate({ _max: { version: true } })
    )._max.version?.toString() ?? '0';

  beforeAll(async () => {
    prisma = await tenantPrisma.clientFor(POC_TENANT_ID);
    service = new SyncPullService(tenantPrisma);
    await seedReferenceData(prisma);
    await seedTaxedProducts(prisma);
    await seedBarcodes(prisma);
    ({ cajeroRoleId } = await seedCashier(prisma));
    startVersion = await latestVersion();
    terminal = await createTerminal(prisma, 'Caja pull A');
    other = await createTerminal(prisma, 'Caja pull B');
  });

  afterAll(() => tenantPrisma.onModuleDestroy());

  it('la carga inicial trae su terminal, catálogo, medios de pago y solo sus rangos', async () => {
    const { changes } = await pullAll(terminal.terminalId, '0');
    // Con una bitácora larga la carga va en varias páginas, y una entidad
    // puede repetirse entre páginas: vale su última aparición.
    const of = (entity: string, id: string) =>
      changes.filter((c) => c.entity === entity && c.entityId === id);
    const last = (entity: string, id: string) => of(entity, id).at(-1);

    expect(last('Terminal', terminal.terminalId)?.data).toEqual({
      branchId: POC_IDS.branchId,
      warehouseId: POC_IDS.warehouseId,
      active: true,
    });
    expect(of('Terminal', other.terminalId)).toHaveLength(0);

    expect(last('ProductVariant', POC_IDS.variantId)?.data).toMatchObject({
      sku: 'POC-AGUA-600',
      priceIncludesTax: true,
      active: true,
    });
    expect(last('PaymentMethod', POC_IDS.paymentMethodId)?.data).toMatchObject({
      code: 'CASH',
      allowsChange: true,
      active: true,
    });

    expect(last('NumberingRange', terminal.numberingRangeId)?.data).toEqual({
      documentType: 'POS_EQUIVALENT',
      prefix: terminal.prefix,
      rangeFrom: 1,
      rangeTo: 100000,
      nextNumber: 1,
      validFrom: '2026-01-01',
      validTo: '2027-12-31',
      active: true,
    });
    // El rango de otra caja nunca llega con datos.
    for (const c of of('NumberingRange', other.numberingRangeId)) {
      expect(c.data).toBeNull();
    }
    // En orden de versión.
    const versions = changes.map((c) => BigInt(c.version));
    expect([...versions].sort((a, b) => (a < b ? -1 : 1))).toEqual(versions);
  });

  it('pagina sin perder ni repetir cambios', async () => {
    // Desde antes de crear las terminales de la prueba: una base usada por
    // muchas simulaciones tiene una bitácora larga.
    const big = await pullAll(terminal.terminalId, startVersion, 1000);
    const small = await pullAll(terminal.terminalId, startVersion, 2);
    expect(small.pages).toBeGreaterThan(1);
    // Otras pruebas escriben en la misma base en paralelo: lo que vio la
    // lectura grande debe estar en la paginada (quizá con una versión mayor,
    // si cambió entre las dos), y la paginada llega al menos igual de lejos.
    expect(BigInt(small.toVersion)).toBeGreaterThanOrEqual(
      BigInt(big.toVersion),
    );
    const key = (c: SyncChange) => `${c.entity}:${c.entityId}`;
    const paged = new Set(small.changes.map(key));
    expect(big.changes.map(key).filter((k) => !paged.has(k))).toEqual([]);
  });

  it('desde la última versión solo llega lo que cambió después', async () => {
    const since = await latestVersion();
    const price = (1000 + Math.floor(Math.random() * 9000)).toFixed(2);
    await prisma.productVariant.update({
      where: { id: POC_IDS.variantId },
      data: { price },
    });
    // Mover el consecutivo en el servidor no es un cambio para la caja.
    await prisma.numberingRange.update({
      where: { id: terminal.numberingRangeId },
      data: { nextNumber: { increment: 5 } },
    });

    const { changes: all } = await pullAll(terminal.terminalId, since);
    // Solo lo de esta prueba (otras escriben en la misma base en paralelo).
    const changes = all.filter((c) =>
      [POC_IDS.variantId, terminal.numberingRangeId].includes(c.entityId),
    );

    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      entity: 'ProductVariant',
      entityId: POC_IDS.variantId,
      data: { price },
    });
  });

  it('desactivar el producto desactiva su variante en la caja', async () => {
    const since = await latestVersion();
    await prisma.product.update({
      where: { id: POC_IDS.productId },
      data: { active: false },
    });
    try {
      const { changes: all } = await pullAll(terminal.terminalId, since);
      const changes = all.filter((c) => c.entityId === POC_IDS.variantId);
      expect(changes).toEqual([
        expect.objectContaining({
          entity: 'ProductVariant',
          entityId: POC_IDS.variantId,
          data: expect.objectContaining({ active: false }),
        }),
      ]);
    } finally {
      await prisma.product.update({
        where: { id: POC_IDS.productId },
        data: { active: true },
      });
    }
  });

  it('un rango que pasa a otra terminal llega sin datos', async () => {
    const since = await latestVersion();
    const rangeId = newId();
    await prisma.numberingRange.create({
      data: {
        id: rangeId,
        terminalId: terminal.terminalId,
        documentType: 'POS_EQUIVALENT',
        prefix: `M${rangeId.slice(-8).toUpperCase()}`,
        resolutionNumber: 'POC-0001',
        resolutionDate: new Date('2026-01-01T05:00:00Z'),
        rangeFrom: 1,
        rangeTo: 10,
        nextNumber: 1,
        validFrom: new Date('2026-01-01T05:00:00Z'),
        validTo: new Date('2027-12-31T05:00:00Z'),
      },
    });
    await prisma.numberingRange.update({
      where: { id: rangeId },
      data: { terminalId: other.terminalId },
    });

    const only = (list: SyncChange[]) =>
      list.filter((c) => c.entityId === rangeId);
    const mine = await pullAll(terminal.terminalId, since);
    expect(only(mine.changes)).toEqual([
      expect.objectContaining({ entityId: rangeId, data: null }),
    ]);
    const theirs = await pullAll(other.terminalId, since);
    expect(only(theirs.changes)).toEqual([
      expect.objectContaining({
        entityId: rangeId,
        data: expect.objectContaining({ rangeTo: 10 }),
      }),
    ]);
  });

  it('rechaza una versión mal formada', async () => {
    await expect(
      service.pull({ terminalId: terminal.terminalId, sinceVersion: '-1' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('una terminal desconocida no recibe nada', async () => {
    const page = await service.pull({ terminalId: newId(), sinceVersion: '0' });
    expect(page).toMatchObject({ toVersion: '0', hasMore: false, changes: [] });
  });

  describe.skipIf(!triggers.taxes)('impuestos', () => {
    const T = POC_TAX_IDS;
    const lastOf = (changes: SyncChange[], entity: string, id: string) =>
      changes.filter((c) => c.entity === entity && c.entityId === id).at(-1);

    it('la carga inicial trae las tarifas con sus versiones y los impuestos de cada variante', async () => {
      const { changes } = await pullAll(terminal.terminalId, '0');

      expect(lastOf(changes, 'TaxRate', T.iva19RateId)?.data).toEqual({
        taxId: T.ivaTaxId,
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
        active: true,
      });
      expect(lastOf(changes, 'TaxRate', T.bolsa2025RateId)?.data).toMatchObject(
        {
          amountPerUnit: '70.0000',
          seriesCode: 'INC_BOLSA',
          validTo: '2026-01-01T05:00:00.000Z',
        },
      );
      expect(lastOf(changes, 'TaxRate', T.bolsa2026RateId)?.data).toMatchObject(
        {
          amountPerUnit: '73.0000',
          validTo: null,
        },
      );
      expect(
        lastOf(changes, 'ProductVariant', T.gaseosaVariantId)?.data,
      ).toMatchObject({
        price: '2380.00',
        priceIncludesTax: true,
        taxes: [{ taxId: T.ivaTaxId, rateId: T.iva19RateId }],
      });
      expect(
        lastOf(changes, 'ProductVariant', POC_IDS.variantId)?.data,
      ).toMatchObject({ taxes: [] });
    });

    it('asignar o quitar un impuesto al producto reenvía sus variantes', async () => {
      const since = await latestVersion();
      await prisma.productTax.update({
        where: {
          productId_taxId: {
            productId: T.bolsaProductId,
            taxId: T.bolsaTaxId,
          },
        },
        data: { rateId: T.bolsa2026RateId },
      });
      try {
        const { changes } = await pullAll(terminal.terminalId, since);
        expect(
          lastOf(changes, 'ProductVariant', T.bolsaVariantId)?.data,
        ).toMatchObject({
          taxes: [{ taxId: T.bolsaTaxId, rateId: T.bolsa2026RateId }],
        });
      } finally {
        await prisma.productTax.update({
          where: {
            productId_taxId: {
              productId: T.bolsaProductId,
              taxId: T.bolsaTaxId,
            },
          },
          data: { rateId: T.bolsa2025RateId },
        });
      }
    });

    it('quitar el impuesto deja la variante sin impuestos; volver a asignarlo lo trae', async () => {
      const key = {
        productId_taxId: {
          productId: T.gaseosaProductId,
          taxId: T.ivaTaxId,
        },
      };
      const since = await latestVersion();
      await prisma.productTax.delete({ where: key });
      let removed: SyncChange[] = [];
      try {
        removed = (await pullAll(terminal.terminalId, since)).changes;
      } finally {
        await prisma.productTax.create({
          data: {
            productId: T.gaseosaProductId,
            taxId: T.ivaTaxId,
            rateId: T.iva19RateId,
          },
        });
      }
      expect(
        lastOf(removed, 'ProductVariant', T.gaseosaVariantId)?.data,
      ).toMatchObject({ taxes: [] });
      const restored = await pullAll(terminal.terminalId, since);
      expect(
        lastOf(restored.changes, 'ProductVariant', T.gaseosaVariantId)?.data,
      ).toMatchObject({
        taxes: [{ taxId: T.ivaTaxId, rateId: T.iva19RateId }],
      });
    });

    it('borrar el impuesto deja inactivas todas sus tarifas', async () => {
      const since = await latestVersion();
      await prisma.tax.update({
        where: { id: T.bolsaTaxId },
        data: { deletedAt: new Date() },
      });
      let changes: SyncChange[] = [];
      try {
        changes = (await pullAll(terminal.terminalId, since)).changes;
      } finally {
        await prisma.tax.update({
          where: { id: T.bolsaTaxId },
          data: { deletedAt: null },
        });
      }
      for (const id of [T.bolsa2025RateId, T.bolsa2026RateId]) {
        expect(lastOf(changes, 'TaxRate', id)?.data).toMatchObject({
          active: false,
        });
      }
    });

    it('una tarifa nueva de la serie llega; un cambio del impuesto reenvía sus tarifas', async () => {
      const since = await latestVersion();
      const futureId = newId();
      await prisma.taxRate.create({
        data: {
          id: futureId,
          taxId: T.ivaTaxId,
          name: 'IVA prueba futura',
          calculation: 'PERCENT',
          rate: '19',
          seriesCode: `PRUEBA_${futureId.slice(-8)}`,
          validFrom: new Date('2030-01-01T05:00:00.000Z'),
        },
      });
      await prisma.tax.update({
        where: { id: T.ivaTaxId },
        data: { name: `IVA ${futureId.slice(-4)}` },
      });
      try {
        const { changes } = await pullAll(terminal.terminalId, since);
        expect(lastOf(changes, 'TaxRate', futureId)?.data).toMatchObject({
          validFrom: '2030-01-01T05:00:00.000Z',
          active: true,
        });
        // El cambio del impuesto anota todas sus tarifas.
        expect(lastOf(changes, 'TaxRate', T.iva19RateId)).toBeDefined();
      } finally {
        await prisma.taxRate.update({
          where: { id: futureId },
          data: { deletedAt: new Date() },
        });
        await prisma.tax.update({
          where: { id: T.ivaTaxId },
          data: { name: 'IVA' },
        });
      }
      const after = await pullAll(terminal.terminalId, since);
      expect(lastOf(after.changes, 'TaxRate', futureId)?.data).toMatchObject({
        active: false,
      });
    });
  });

  describe.skipIf(!triggers.barcodes)('códigos de barras', () => {
    const B = POC_BARCODE_IDS;
    const lastOf = (changes: SyncChange[], entity: string, id: string) =>
      changes.filter((c) => c.entity === entity && c.entityId === id).at(-1);

    it('la carga inicial trae los códigos con su empaque y el PLU de báscula', async () => {
      const { changes } = await pullAll(terminal.terminalId, '0');
      expect(lastOf(changes, 'Barcode', B.aguaEanId)?.data).toEqual({
        variantId: POC_IDS.variantId,
        code: POC_BARCODES.aguaEan,
        kind: 'EAN13',
        packQuantity: '1.0000',
        active: true,
      });
      expect(lastOf(changes, 'Barcode', B.aguaPackId)?.data).toMatchObject({
        packQuantity: '6.0000',
      });
      expect(lastOf(changes, 'Barcode', B.tomatePluId)?.data).toEqual({
        variantId: B.tomateVariantId,
        code: POC_BARCODES.tomatePlu,
        kind: 'SCALE_PLU',
        packQuantity: '1.0000',
        active: true,
      });
    });

    it('borrar un código lo envía inactivo', async () => {
      const since = await latestVersion();
      await prisma.barcode.update({
        where: { id: B.aguaPackId },
        data: { deletedAt: new Date() },
      });
      try {
        const { changes } = await pullAll(terminal.terminalId, since);
        expect(lastOf(changes, 'Barcode', B.aguaPackId)?.data).toMatchObject({
          active: false,
        });
      } finally {
        await prisma.barcode.update({
          where: { id: B.aguaPackId },
          data: { deletedAt: null },
        });
      }
    });

    it('el formato de báscula llega solo a su sucursal; si se va, llega sin datos', async () => {
      const otherBranch = await prisma.branch.create({
        data: { code: `POC-${newId().slice(-8)}`, name: 'Otra sucursal' },
      });
      const since = await latestVersion();
      const format = await prisma.scaleLabelFormat.create({
        data: {
          branchId: POC_IDS.branchId,
          prefix: '28',
          valueKind: 'PRICE',
        },
      });
      try {
        const mine = await pullAll(terminal.terminalId, since);
        expect(
          lastOf(mine.changes, 'ScaleLabelFormat', format.id)?.data,
        ).toEqual({
          prefix: '28',
          pluLength: 5,
          valueLength: 5,
          valueKind: 'PRICE',
          active: true,
        });

        const moved = await latestVersion();
        await prisma.scaleLabelFormat.update({
          where: { id: format.id },
          data: { branchId: otherBranch.id },
        });
        const after = await pullAll(terminal.terminalId, moved);
        expect(
          lastOf(after.changes, 'ScaleLabelFormat', format.id),
        ).toMatchObject({
          data: null,
        });
      } finally {
        await prisma.scaleLabelFormat.delete({ where: { id: format.id } });
        await prisma.branch.delete({ where: { id: otherBranch.id } });
      }
    });

    it('rechaza un formato que no cabe en un EAN-13', async () => {
      await expect(
        prisma.scaleLabelFormat.create({
          data: {
            branchId: POC_IDS.branchId,
            prefix: '29',
            pluLength: 6,
            valueLength: 6,
          },
        }),
      ).rejects.toThrow();
    });
  });

  describe.skipIf(!triggers.users)('usuarios con PIN y roles', () => {
    const lastOf = (changes: SyncChange[], entity: string, id: string) =>
      changes.filter((c) => c.entity === entity && c.entityId === id).at(-1);

    it('la carga inicial trae al cajero con el hash de su PIN y su rol, y el rol con sus reglas', async () => {
      const { changes } = await pullAll(terminal.terminalId, '0');
      const cashier = lastOf(changes, 'User', POC_IDS.cashierId)?.data as {
        name: string;
        pinHash: string;
        roleIds: string[];
        active: boolean;
      };
      expect(cashier).toMatchObject({
        name: 'Cajera de prueba',
        roleIds: [cajeroRoleId],
        active: true,
      });
      expect(await verifyPin(POC_CASHIER_PIN, cashier.pinHash)).toBe(true);
      // Nunca la contraseña ni el correo.
      expect(Object.keys(cashier).sort()).toEqual([
        'active',
        'name',
        'pinHash',
        'roleIds',
      ]);
      expect(lastOf(changes, 'Role', cajeroRoleId)?.data).toMatchObject({
        name: 'cajero',
        active: true,
        rules: expect.arrayContaining([
          expect.objectContaining({ action: 'create', subject: 'Sale' }),
        ]),
      });
    });

    it('un rol de otra sucursal no llega; asignarlo o quitarlo reenvía al usuario', async () => {
      const otherBranch = await prisma.branch.create({
        data: { code: `POC-${newId().slice(-8)}`, name: 'Otra sucursal' },
      });
      const role = await prisma.role.create({
        data: { name: `prueba-${newId().slice(-8)}`, rules: [] },
      });
      const since = await latestVersion();
      const assigned = await prisma.userRole.create({
        data: {
          userId: POC_IDS.cashierId,
          roleId: role.id,
          branchId: otherBranch.id,
        },
      });
      try {
        const { changes } = await pullAll(terminal.terminalId, since);
        expect(lastOf(changes, 'User', POC_IDS.cashierId)?.data).toMatchObject({
          roleIds: [cajeroRoleId],
        });
      } finally {
        await prisma.userRole.delete({ where: { id: assigned.id } });
        await prisma.role.update({
          where: { id: role.id },
          data: { deletedAt: new Date() },
        });
        await prisma.branch.delete({ where: { id: otherBranch.id } });
      }
    });

    it('borrar el PIN llega sin PIN; tocar solo updatedAt no anota nada', async () => {
      const since = await latestVersion();
      await prisma.user.update({
        where: { id: POC_IDS.cashierId },
        data: { updatedAt: new Date() },
      });
      expect(await latestVersion()).toBe(since);

      await prisma.user.update({
        where: { id: POC_IDS.cashierId },
        data: { pinHash: null },
      });
      try {
        const { changes } = await pullAll(terminal.terminalId, since);
        expect(lastOf(changes, 'User', POC_IDS.cashierId)?.data).toMatchObject({
          pinHash: null,
          active: true,
        });
      } finally {
        await seedCashier(prisma);
      }
    });
  });
});
