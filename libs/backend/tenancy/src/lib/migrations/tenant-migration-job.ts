/**
 * Job de migraciones por oleadas (`docs/arquitectura.md` §5 y
 * `docs/pruebas-de-concepto/neon.md` §7, condición 2).
 *
 * 1. Lista los tenants con base (`PROVISIONING`, `ACTIVE`, `SUSPENDED`).
 * 2. Los que ya están en la versión objetivo quedan `SKIPPED`, salvo `force`:
 *    así no se despierta el cómputo de cada cliente sin necesidad.
 * 3. Ola 1, el canario (5 %, al menos uno); ola 2, el resto.
 * 4. Cada tenant: `migrate deploy` con la cadena directa, reintento ante
 *    `P1001` (cómputo despertando) y verificación por nombre de migración.
 * 5. Si algo falla en una ola, no sigue: lo pendiente queda `SKIPPED`.
 * 6. Tras migrar, busca datos viejos que alguien debe revisar
 *    (`tenant-data-review.ts`) y los registra. No hacen fallar el tenant ni
 *    detienen la ola.
 *
 * Toda migración sigue expand/contract (regla 12): mientras corre el job,
 * conviven bases en dos versiones y cajas offline con apps anteriores.
 */
import type {
  DirectUrlResolver,
  MigrationRunner,
  MigrationStore,
  MigrationTarget,
  PlannedTenant,
} from './migration-ports';
import { applyMigrations, describeError } from './apply-migrations';

export interface MigrationJobOptions {
  /** Migraciones del repo, en orden (nombres de carpeta). */
  readonly migrations: readonly string[];
  readonly concurrency: number;
  readonly startedBy: string;
  readonly description?: string;
  /** Solo planear: no crea la corrida ni toca bases. */
  readonly dryRun?: boolean;
  /** Incluir también los que el plano de control da por actualizados. */
  readonly force?: boolean;
  /** Fracción del canario. Por defecto 0.05. */
  readonly canaryRatio?: number;
  /** Intentos ante P1001. Por defecto 3. */
  readonly maxAttempts?: number;
  /** Espera entre intentos, en ms. Por defecto 5000. */
  readonly retryDelayMs?: number;
}

export interface MigrationJobDeps {
  readonly store: MigrationStore;
  readonly runner: MigrationRunner;
  readonly resolver: DirectUrlResolver;
  readonly now?: () => Date;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly log?: (line: string) => void;
}

export interface MigrationJobReport {
  readonly runId: string | null;
  readonly targetVersion: string;
  readonly plan: readonly PlannedTenant[];
  readonly succeeded: readonly string[];
  readonly failed: readonly { tenantId: string; error: string }[];
  /** Migrados con datos por revisar (`MigrationRunTenant.reviewFindings`). */
  readonly needsReview: readonly {
    tenantId: string;
    findings: readonly string[];
  }[];
  /** Ya actualizados más los que no se migraron al detenerse. */
  readonly skipped: number;
  /** Se detuvo antes de terminar todas las olas. */
  readonly aborted: boolean;
}

export class MigrationJobError extends Error {
  override readonly name = 'MigrationJobError';
}

export class TenantMigrationJob {
  private readonly now: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly log: (line: string) => void;

  constructor(private readonly deps: MigrationJobDeps) {
    this.now = deps.now ?? (() => new Date());
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.log = deps.log ?? (() => undefined);
  }

  async run(options: MigrationJobOptions): Promise<MigrationJobReport> {
    const { migrations } = options;
    if (!migrations.length) {
      throw new MigrationJobError('No hay migraciones en el repositorio');
    }
    if (!Number.isInteger(options.concurrency) || options.concurrency < 1) {
      throw new MigrationJobError(
        'La concurrencia debe ser un entero mayor que 0',
      );
    }
    const targetVersion = migrations[migrations.length - 1];
    const plan = planWaves(
      await this.deps.store.listTargets(),
      targetVersion,
      options,
    );
    const pending = plan.filter((t) => t.state === 'PENDING');
    this.log(
      `Versión objetivo ${targetVersion}: ${plan.length} tenants, ` +
        `${pending.filter((t) => t.wave === 1).length} en el canario, ` +
        `${pending.filter((t) => t.wave === 2).length} después, ` +
        `${plan.length - pending.length} ya actualizados`,
    );
    const empty = {
      targetVersion,
      plan,
      succeeded: [],
      failed: [],
      needsReview: [],
      skipped: plan.length - pending.length,
      aborted: false,
    };
    if (options.dryRun) return { runId: null, ...empty };

    const unfinished = await this.deps.store.unfinishedRuns();
    if (unfinished.length) {
      throw new MigrationJobError(
        `Hay una corrida sin terminar (${unfinished[0].id}, ${unfinished[0].startedAt.toISOString()}). ` +
          'Si se cayó, revísala y ciérrala antes de empezar otra.',
      );
    }

    // Sin esto, el primer tenant migraría y su registro fallaría, dejando
    // bases migradas en RUNNING.
    const problem = await this.deps.store.schemaProblem();
    if (problem) throw new MigrationJobError(problem);

    const runId = await this.deps.store.createRun({
      targetVersion,
      description: options.description ?? null,
      startedBy: options.startedBy,
      tenants: plan,
    });
    const succeeded: string[] = [];
    const failed: { tenantId: string; error: string }[] = [];
    const needsReview: { tenantId: string; findings: readonly string[] }[] =
      [];
    let aborted = false;
    try {
      for (const wave of [1, 2] as const) {
        const tenants = pending.filter((t) => t.wave === wave);
        if (!tenants.length) continue;
        let waveFailures = 0;
        await mapLimit(tenants, options.concurrency, async ({ tenantId }) => {
          const result = await this.migrateTenant(
            runId,
            tenantId,
            migrations,
            options,
          );
          if (result.ok) {
            succeeded.push(tenantId);
            if (result.findings.length) {
              needsReview.push({ tenantId, findings: result.findings });
            }
          } else {
            waveFailures++;
            failed.push({ tenantId, error: result.error });
          }
        });
        if (waveFailures) {
          aborted = wave === 1 && pending.some((t) => t.wave === 2);
          this.log(`Ola ${wave}: ${waveFailures} con fallas; no se sigue`);
          break;
        }
        this.log(
          `Ola ${wave} verificada: ${tenants.length} tenants en ${targetVersion}`,
        );
      }
    } finally {
      const notRun = await this.deps.store.skipPending(runId);
      await this.deps.store.finishRun(runId, this.now());
      if (notRun) this.log(`${notRun} tenants quedaron sin migrar (SKIPPED)`);
    }
    const skipped = plan.length - succeeded.length - failed.length;
    return {
      runId,
      targetVersion,
      plan,
      succeeded,
      failed,
      needsReview,
      skipped,
      aborted,
    };
  }

  private async migrateTenant(
    runId: string,
    tenantId: string,
    migrations: readonly string[],
    options: MigrationJobOptions,
  ): Promise<
    { ok: true; findings: readonly string[] } | { ok: false; error: string }
  > {
    const { store, runner, resolver } = this.deps;
    const startedAt = this.now();
    await store.markRunning(runId, tenantId, startedAt);
    let error: string | undefined;
    let attempts = 0;
    let findings: readonly string[] = [];
    try {
      const url = await resolver.resolveDirectDatabaseUrl(tenantId);
      ({ error, attempts } = await applyMigrations(runner, url, migrations, {
        maxAttempts: options.maxAttempts,
        retryDelayMs: options.retryDelayMs,
        sleep: this.sleep,
      }));
      if (!error) findings = await this.reviewData(url);
    } catch (caught) {
      // El resolver: solo el tipo y un mensaje limpio.
      error = describeError(caught);
    }
    const finishedAt = this.now();
    const durationMs = finishedAt.getTime() - startedAt.getTime();
    const retries = attempts > 1 ? ` (${attempts} intentos)` : '';
    if (error) {
      await store.markFinished(runId, tenantId, {
        state: 'FAILED',
        startedAt,
        finishedAt,
        durationMs,
        error,
      });
      this.log(`  ${tenantId}: FALLÓ en ${durationMs} ms${retries}: ${error}`);
      return { ok: false, error };
    }
    await store.markFinished(runId, tenantId, {
      state: 'SUCCEEDED',
      startedAt,
      finishedAt,
      durationMs,
      reviewFindings: findings,
    });
    await store.recordSchemaVersion(
      tenantId,
      migrations[migrations.length - 1],
      finishedAt,
    );
    this.log(`  ${tenantId}: ok en ${durationMs} ms${retries}`);
    for (const finding of findings) {
      this.log(`    POR REVISAR: ${finding}`);
    }
    return { ok: true, findings };
  }

  /**
   * Datos por revisar. Si la revisión misma falla, queda como hallazgo: la
   * migración ya terminó bien y no se marca como fallida.
   */
  private async reviewData(url: string): Promise<readonly string[]> {
    try {
      return await this.deps.runner.reviewData(url);
    } catch (caught) {
      return [`No se pudieron revisar los datos: ${describeError(caught)}`];
    }
  }
}

/**
 * Olas: los que ya están en la versión objetivo quedan fuera (salvo `force`);
 * del resto, el canario son los primeros por id (UUIDv7: los más antiguos),
 * con un mínimo de uno.
 */
export function planWaves(
  targets: readonly MigrationTarget[],
  targetVersion: string,
  options: Pick<MigrationJobOptions, 'force' | 'canaryRatio'>,
): PlannedTenant[] {
  const ratio = options.canaryRatio ?? 0.05;
  if (!(ratio > 0 && ratio <= 1)) {
    throw new MigrationJobError('canaryRatio debe estar entre 0 y 1');
  }
  const eligible = [...targets]
    .filter((t) => t.status !== 'CANCELLED')
    .sort((a, b) => a.tenantId.localeCompare(b.tenantId));
  const upToDate = (t: MigrationTarget) =>
    !options.force && t.schemaVersion === targetVersion;
  const toMigrate = eligible.filter((t) => !upToDate(t));
  const canary = toMigrate.length
    ? Math.max(1, Math.ceil(toMigrate.length * ratio))
    : 0;
  const canaryIds = new Set(toMigrate.slice(0, canary).map((t) => t.tenantId));
  return eligible.map((t) => ({
    tenantId: t.tenantId,
    wave: canaryIds.has(t.tenantId) ? 1 : 2,
    state: upToDate(t) ? 'SKIPPED' : 'PENDING',
  }));
}

async function mapLimit<T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      await task(item);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
}
