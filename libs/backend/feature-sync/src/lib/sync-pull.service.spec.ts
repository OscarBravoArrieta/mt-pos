// Pruebas de integración de syncPull contra una base real del cliente, con
// la migración de la bitácora (triggers de ChangeLog) aplicada. Se saltan si
// no hay TENANT_DATABASE_URL (por ejemplo en el CI, sin secretos) o si esa
// base aún no tiene la migración 20261211150000_change_log_triggers; en ese
// caso lo avisan en la salida.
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
import { newId } from '@mt-pos/shared-domain';
import type { ClsService } from 'nestjs-cls';
import {
  POC_IDS,
  createTerminal,
  seedReferenceData,
  type PocTerminal,
} from '../testing/poc-fixtures';
import { SyncPullService } from './sync-pull.service';

const envFile = join(import.meta.dirname, '../../../../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
const hasDatabase = Boolean(process.env['TENANT_DATABASE_URL']);

/** ¿La base de prueba ya tiene los triggers de la bitácora? */
async function hasChangeLogTriggers(): Promise<boolean> {
  const cls = { get: () => POC_TENANT_ID } as unknown as ClsService;
  const probe = new TenantPrismaService(
    cls,
    new EnvSingleTenantResolver(process.env),
  );
  try {
    const prisma = await probe.clientFor(POC_TENANT_ID);
    const [row] = await prisma.$queryRaw<{ n: bigint }[]>`
      SELECT COUNT(*) AS n FROM pg_trigger WHERE tgname = 'ProductVariant_change_log'`;
    return (row?.n ?? 0n) > 0n;
  } finally {
    await probe.onModuleDestroy();
  }
}

const migrated = hasDatabase && (await hasChangeLogTriggers());
if (hasDatabase && !migrated) {
  console.warn(
    'syncPull: se saltan las pruebas de integración; falta aplicar la migración 20261211150000_change_log_triggers a la base de TENANT_DATABASE_URL.',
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
});
