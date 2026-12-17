// Pruebas de integración de la compactación de la bitácora contra la base
// real del cliente de prueba (Neon), con los triggers de ChangeLog aplicados
// (hasta 20261214150100_change_log_barcodes) y el índice de
// 20261217150000_change_log_compaction_index. Se saltan si no hay
// TENANT_DATABASE_URL (por ejemplo en el CI, sin secretos) o si falta alguna
// de esas migraciones; en ese caso lo avisan en la salida.
//
// La base de prueba la comparten otros archivos que corren en paralelo: cada
// prueba compacta solo las entidades que ella crea (`entityIds`).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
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
} from '../../testing/poc-fixtures';
import { SyncPullService } from '../sync-pull.service';
import { compactChangeLog } from './change-log-compaction';

const envFile = join(import.meta.dirname, '../../../../../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
const hasDatabase = Boolean(process.env['TENANT_DATABASE_URL']);

async function isMigrated(): Promise<boolean> {
  const cls = { get: () => POC_TENANT_ID } as unknown as ClsService;
  const probe = new TenantPrismaService(
    cls,
    new EnvSingleTenantResolver(process.env),
  );
  try {
    const prisma = await probe.clientFor(POC_TENANT_ID);
    const rows = await prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM pg_trigger
      WHERE tgname IN ('Terminal_change_log', 'ScaleLabelFormat_change_log')`;
    const [index] = await prisma.$queryRaw<{ found: boolean }[]>`
      SELECT to_regclass('"ChangeLog_entity_entityId_version_idx"') IS NOT NULL AS found`;
    return Number(rows[0]?.n ?? 0) === 2 && index?.found === true;
  } finally {
    await probe.onModuleDestroy();
  }
}

const migrated = hasDatabase && (await isMigrated());
if (hasDatabase && !migrated) {
  console.warn(
    'compactChangeLog: se saltan las pruebas; faltan los triggers de la bitácora (hasta 20261214150100_change_log_barcodes) o la migración 20261217150000_change_log_compaction_index en la base de TENANT_DATABASE_URL.',
  );
}

interface LogRow {
  version: bigint;
  entity: string;
  entityId: string;
  branchId: string | null;
}

describe.skipIf(!migrated)('compactChangeLog contra la base real', () => {
  const cls = { get: () => POC_TENANT_ID } as unknown as ClsService;
  const tenantPrisma = new TenantPrismaService(
    cls,
    new EnvSingleTenantResolver(process.env),
  );
  let prisma: TenantPrismaClient;
  let service: SyncPullService;

  beforeAll(async () => {
    prisma = await tenantPrisma.clientFor(POC_TENANT_ID);
    service = new SyncPullService(tenantPrisma);
    await seedReferenceData(prisma);
  });

  afterAll(async () => {
    await tenantPrisma.onModuleDestroy();
  });

  const logOf = (ids: readonly string[]): Promise<LogRow[]> =>
    prisma.changeLog.findMany({
      where: { entityId: { in: [...ids] } },
      orderBy: { version: 'asc' },
      select: { version: true, entity: true, entityId: true, branchId: true },
    });

  /**
   * Estado al que llega una caja que hace pull desde `since` hasta el final,
   * aplicando cada cambio en orden (el último gana). Solo las entidades `ids`.
   */
  async function stateFrom(
    terminalId: string,
    since: string,
    ids: ReadonlySet<string>,
  ): Promise<Record<string, unknown>> {
    const state: Record<string, unknown> = {};
    let page: SyncPullResponse;
    do {
      page = await service.pull({ terminalId, sinceVersion: since, limit: 50 });
      for (const change of page.changes as SyncChange[]) {
        if (ids.has(change.entityId)) {
          state[`${change.entity}:${change.entityId}`] = change.data;
        }
      }
      since = page.toVersion;
    } while (page.hasMore);
    return state;
  }

  /** Arma historia: varios cambios de la terminal, su rango y un formato que se muda. */
  async function history(): Promise<{
    terminal: PocTerminal;
    formatId: string;
    otherBranchId: string;
    ids: string[];
    cleanup: () => Promise<void>;
  }> {
    const otherBranch = await prisma.branch.create({
      data: { code: `POC-${newId().slice(-8)}`, name: 'Otra sucursal' },
    });
    const terminal = await createTerminal(prisma, 'Caja compactar');
    for (const name of ['Caja compactar 2', 'Caja compactar 3']) {
      await prisma.terminal.update({
        where: { id: terminal.terminalId },
        data: { name },
      });
    }
    await prisma.numberingRange.update({
      where: { id: terminal.numberingRangeId },
      data: { rangeTo: 200000 },
    });
    const format = await prisma.scaleLabelFormat.create({
      data: { branchId: POC_IDS.branchId, prefix: '27', valueKind: 'WEIGHT' },
    });
    await prisma.scaleLabelFormat.update({
      where: { id: format.id },
      data: { valueKind: 'PRICE' },
    });
    // Sale de la sucursal de la caja: deja una fila con cada sucursal.
    await prisma.scaleLabelFormat.update({
      where: { id: format.id },
      data: { branchId: otherBranch.id },
    });
    await prisma.scaleLabelFormat.update({
      where: { id: format.id },
      data: { pluLength: 4, valueLength: 6 },
    });
    return {
      terminal,
      formatId: format.id,
      otherBranchId: otherBranch.id,
      ids: [terminal.terminalId, terminal.numberingRangeId, format.id],
      cleanup: async () => {
        await prisma.scaleLabelFormat.delete({ where: { id: format.id } });
        await prisma.branch.delete({ where: { id: otherBranch.id } });
      },
    };
  }

  it('deja solo la fila más nueva de cada entidad y sucursal', async () => {
    const h = await history();
    try {
      const before = await logOf(h.ids);
      const report = await compactChangeLog(prisma, {
        entityIds: h.ids,
        batchSize: 2,
        olderThanDays: 0,
      });
      const after = await logOf(h.ids);

      // Lo que debe quedar: la versión mayor de cada grupo.
      const expected = new Map<string, bigint>();
      for (const r of before) {
        expected.set(`${r.entity}:${r.entityId}:${r.branchId}`, r.version);
      }
      expect(after.map((r) => r.version)).toEqual(
        [...expected.values()].sort((a, b) => (a < b ? -1 : 1)),
      );
      expect(report.deleted).toBe(before.length - after.length);
      expect(report.batches).toBeGreaterThan(1);

      // El formato conserva la fila de la sucursal que dejó.
      expect(
        after
          .filter((r) => r.entityId === h.formatId)
          .map((r) => r.branchId)
          .sort(),
      ).toEqual([POC_IDS.branchId, h.otherBranchId].sort());

      // Repetirla no cambia nada.
      const again = await compactChangeLog(prisma, {
        entityIds: h.ids,
        olderThanDays: 0,
      });
      expect(again.deleted).toBe(0);
      expect(await logOf(h.ids)).toEqual(after);
    } finally {
      await h.cleanup();
    }
  });

  it('desde cualquier versión, la caja termina igual que antes de compactar', async () => {
    const h = await history();
    try {
      const ids = new Set(h.ids);
      const before = await logOf(h.ids);
      // Desde antes de la historia y desde justo antes de cada fila.
      const sinces = before.map((r) => (r.version - 1n).toString());
      const expected = await Promise.all(
        sinces.map((s) => stateFrom(h.terminal.terminalId, s, ids)),
      );
      // La caja de la sucursal original ve salir el formato.
      expect(expected[0]?.[`ScaleLabelFormat:${h.formatId}`]).toBeNull();

      await compactChangeLog(prisma, { entityIds: h.ids, olderThanDays: 0 });
      expect((await logOf(h.ids)).length).toBeLessThan(before.length);

      const actual = await Promise.all(
        sinces.map((s) => stateFrom(h.terminal.terminalId, s, ids)),
      );
      expect(actual).toEqual(expected);
    } finally {
      await h.cleanup();
    }
  });

  it('con el horizonte por defecto no toca lo reciente', async () => {
    const h = await history();
    try {
      const before = await logOf(h.ids);
      const report = await compactChangeLog(prisma, { entityIds: h.ids });
      expect(report.deleted).toBe(0);
      expect(await logOf(h.ids)).toEqual(before);
    } finally {
      await h.cleanup();
    }
  });

  it('sin entidades no borra nada', async () => {
    expect(await compactChangeLog(prisma, { entityIds: [] })).toEqual({
      deleted: 0,
      batches: 0,
      upToVersion: '0',
    });
  });

  it('rechaza un lote inválido', async () => {
    await expect(compactChangeLog(prisma, { batchSize: 0 })).rejects.toThrow(
      RangeError,
    );
  });
});
