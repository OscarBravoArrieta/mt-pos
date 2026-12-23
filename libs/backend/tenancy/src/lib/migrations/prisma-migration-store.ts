/**
 * `MigrationStore` real sobre el cliente Prisma del plano de control:
 * `MigrationRun`, `MigrationRunTenant` y `TenantDatabase.schemaVersion`.
 */
import type { PrismaClient as ControlPlanePrismaClient } from '../../generated/control-plane/client';
import type {
  MigrationStore,
  MigrationTarget,
  PlannedTenant,
  TenantOutcome,
} from './migration-ports';

export class PrismaMigrationStore implements MigrationStore {
  constructor(private readonly db: ControlPlanePrismaClient) {}

  async listTargets(): Promise<readonly MigrationTarget[]> {
    const rows = await this.db.tenantDatabase.findMany({
      where: {
        tenant: { status: { in: ['PROVISIONING', 'ACTIVE', 'SUSPENDED'] } },
      },
      select: {
        tenantId: true,
        schemaVersion: true,
        tenant: { select: { status: true } },
      },
    });
    return rows.map((r) => ({
      tenantId: r.tenantId,
      status: r.tenant.status,
      schemaVersion: r.schemaVersion,
    }));
  }

  unfinishedRuns(): Promise<readonly { id: string; startedAt: Date }[]> {
    return this.db.migrationRun.findMany({
      where: { finishedAt: null },
      select: { id: true, startedAt: true },
      orderBy: { startedAt: 'asc' },
    });
  }

  async schemaProblem(): Promise<string | null> {
    const [column] = await this.db.$queryRaw<{ found: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'MigrationRunTenant'
          AND column_name = 'reviewFindings'
      ) AS found`;
    return column?.found
      ? null
      : 'Al plano de control le falta la migración 20261223130000_migration_review (MigrationRunTenant.reviewFindings): aplíquela antes de migrar tenants';
  }

  async createRun(input: {
    readonly targetVersion: string;
    readonly description: string | null;
    readonly startedBy: string;
    readonly tenants: readonly PlannedTenant[];
  }): Promise<string> {
    const run = await this.db.migrationRun.create({
      data: {
        targetVersion: input.targetVersion,
        description: input.description,
        startedBy: input.startedBy,
        tenants: {
          createMany: {
            data: input.tenants.map((t) => ({
              tenantId: t.tenantId,
              wave: t.wave,
              state: t.state,
            })),
          },
        },
      },
      select: { id: true },
    });
    return run.id;
  }

  async markRunning(runId: string, tenantId: string, at: Date): Promise<void> {
    await this.db.migrationRunTenant.update({
      where: { runId_tenantId: { runId, tenantId } },
      data: { state: 'RUNNING', startedAt: at },
    });
  }

  async markFinished(
    runId: string,
    tenantId: string,
    outcome: TenantOutcome,
  ): Promise<void> {
    await this.db.migrationRunTenant.update({
      where: { runId_tenantId: { runId, tenantId } },
      data: {
        state: outcome.state,
        startedAt: outcome.startedAt,
        finishedAt: outcome.finishedAt,
        durationMs: outcome.durationMs,
        error: outcome.error ?? null,
        reviewFindings: [...(outcome.reviewFindings ?? [])],
      },
    });
  }

  /**
   * Solo `PENDING`: un `RUNNING` que quedó así (el job se cayó a mitad) pudo
   * haberse migrado; se deja a la vista para revisarlo.
   */
  async skipPending(runId: string): Promise<number> {
    const { count } = await this.db.migrationRunTenant.updateMany({
      where: { runId, state: 'PENDING' },
      data: { state: 'SKIPPED' },
    });
    return count;
  }

  async recordSchemaVersion(
    tenantId: string,
    version: string,
    at: Date,
  ): Promise<void> {
    await this.db.tenantDatabase.update({
      where: { tenantId },
      data: { schemaVersion: version, lastMigratedAt: at },
    });
  }

  async finishRun(runId: string, at: Date): Promise<void> {
    await this.db.migrationRun.update({
      where: { id: runId },
      data: { finishedAt: at },
    });
  }
}
