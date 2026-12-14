import type { TenantPrismaService } from '../tenant-prisma.service';
import { PrismaTerminalProgress } from './terminal-progress';

const TENANT = '0193a5c2-7b1e-7c3a-9d2f-4e5a6b7c8d9e';
const TERMINAL = '0193a5c2-8c2f-7d4b-8e3a-5f6b7c8d9e0f';

function progressWith(
  processed: bigint | null,
  conflicts: bigint | null,
): { progress: PrismaTerminalProgress; conflictWhere: () => unknown } {
  let where: unknown;
  const prisma = {
    processedEvent: {
      aggregate: async () => ({ _max: { localSeq: processed } }),
    },
    syncConflict: {
      aggregate: async (args: { where: unknown }) => {
        where = args.where;
        return { _max: { localSeq: conflicts } };
      },
    },
  };
  const tenants = {
    clientFor: async () => prisma,
  } as unknown as TenantPrismaService;
  return {
    progress: new PrismaTerminalProgress(tenants),
    conflictWhere: () => where,
  };
}

describe('PrismaTerminalProgress', () => {
  it('sin nada recibido de la terminal: null', async () => {
    const { progress } = progressWith(null, null);
    await expect(progress.lastConfirmedSeq(TENANT, TERMINAL)).resolves.toBe(
      null,
    );
  });

  it('el mayor entre ProcessedEvent y SyncConflict', async () => {
    await expect(
      progressWith(180n, 200n).progress.lastConfirmedSeq(TENANT, TERMINAL),
    ).resolves.toBe(200n);
    await expect(
      progressWith(180n, null).progress.lastConfirmedSeq(TENANT, TERMINAL),
    ).resolves.toBe(180n);
    await expect(
      progressWith(null, 7n).progress.lastConfirmedSeq(TENANT, TERMINAL),
    ).resolves.toBe(7n);
  });

  it('no cuenta los conflictos TERMINAL_MISMATCH (los declaró otra caja)', async () => {
    const { progress, conflictWhere } = progressWith(1n, null);
    await progress.lastConfirmedSeq(TENANT, TERMINAL);
    expect(conflictWhere()).toEqual({
      terminalId: TERMINAL,
      NOT: { reason: { startsWith: 'TERMINAL_MISMATCH' } },
    });
  });
});
