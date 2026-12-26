import type {
  DeployResult,
  MigrationRunner,
  MigrationStore,
  MigrationTarget,
  PlannedTenant,
  TenantOutcome,
} from './migration-ports';
import {
  redactConnectionDetails,
  summarizeFailure,
  prismaErrorCode,
} from './sanitize';
import {
  MigrationJobError,
  planWaves,
  TenantMigrationJob,
} from './tenant-migration-job';

const MIGRATIONS = ['20261130215437_init', '20261130220702_sync_rejection'];
const TARGET = MIGRATIONS[1];

/** Ids ordenables como UUIDv7: t00, t01, ... */
const id = (n: number) =>
  `0190b6a1-0000-7000-8000-${String(n).padStart(12, '0')}`;

function targets(
  count: number,
  schemaVersion: string | null = null,
): MigrationTarget[] {
  return Array.from({ length: count }, (_, i) => ({
    tenantId: id(i),
    status: 'ACTIVE',
    schemaVersion,
  }));
}

class FakeStore implements MigrationStore {
  runs: { id: string; finishedAt?: Date; plan: readonly PlannedTenant[] }[] =
    [];
  states = new Map<string, string>();
  outcomes = new Map<string, TenantOutcome>();
  versions = new Map<string, string>();
  unfinished: { id: string; startedAt: Date }[] = [];
  constructor(private readonly list: MigrationTarget[]) {}
  async listTargets() {
    return this.list;
  }
  async unfinishedRuns() {
    return this.unfinished;
  }
  problem: string | null = null;
  async schemaProblem() {
    return this.problem;
  }
  async createRun(input: { tenants: readonly PlannedTenant[] }) {
    const runId = `run-${this.runs.length + 1}`;
    this.runs.push({ id: runId, plan: input.tenants });
    for (const t of input.tenants) this.states.set(t.tenantId, t.state);
    return runId;
  }
  async markRunning(_run: string, tenantId: string) {
    this.states.set(tenantId, 'RUNNING');
  }
  async markFinished(_run: string, tenantId: string, outcome: TenantOutcome) {
    this.states.set(tenantId, outcome.state);
    this.outcomes.set(tenantId, outcome);
  }
  async skipPending() {
    let count = 0;
    for (const [tenantId, state] of this.states) {
      if (state === 'PENDING') {
        this.states.set(tenantId, 'SKIPPED');
        count++;
      }
    }
    return count;
  }
  async recordSchemaVersion(tenantId: string, version: string) {
    this.versions.set(tenantId, version);
  }
  async finishRun(runId: string, at: Date) {
    const run = this.runs.find((r) => r.id === runId);
    if (run) run.finishedAt = at;
  }
}

/** Runner falso: la "URL" es el tenantId, para saber a quién se migró. */
class FakeRunner implements MigrationRunner {
  deployed: string[] = [];
  constructor(
    private readonly behavior: (
      tenantId: string,
      attempt: number,
    ) => DeployResult = () => ({ ok: true }),
    private readonly applied: (tenantId: string) => string[] = () => MIGRATIONS,
  ) {}
  private attempts = new Map<string, number>();
  async deploy(url: string) {
    const tenantId = new URL(url).hostname;
    const attempt = (this.attempts.get(tenantId) ?? 0) + 1;
    this.attempts.set(tenantId, attempt);
    this.deployed.push(tenantId);
    return this.behavior(tenantId, attempt);
  }
  async appliedMigrations(url: string) {
    return new Set(this.applied(new URL(url).hostname));
  }
  /** Hallazgos de la revisión por tenant (o un error al revisar). */
  findings: (tenantId: string) => readonly string[] | Error = () => [];
  reviewed: string[] = [];
  async reviewData(url: string) {
    const tenantId = new URL(url).hostname;
    this.reviewed.push(tenantId);
    const result = this.findings(tenantId);
    if (result instanceof Error) throw result;
    return result;
  }
}

const resolver = {
  async resolveDirectDatabaseUrl(tenantId: string) {
    return `postgresql://app:secret@${tenantId}/neondb?sslmode=verify-full`;
  },
};

function job(store: FakeStore, runner: FakeRunner, log: string[] = []) {
  return new TenantMigrationJob({
    store,
    runner,
    resolver,
    sleep: async () => undefined,
    log: (line) => log.push(line),
  });
}

const base = { migrations: MIGRATIONS, concurrency: 4, startedBy: 'prueba' };

describe('planWaves', () => {
  it('canario del 5 %, al menos uno, con los ids más antiguos', () => {
    const plan = planWaves(targets(40), TARGET, {});
    expect(plan.filter((t) => t.wave === 1).map((t) => t.tenantId)).toEqual([
      id(0),
      id(1),
    ]);
    expect(
      planWaves(targets(3), TARGET, {}).filter((t) => t.wave === 1),
    ).toHaveLength(1);
  });

  it('los ya actualizados quedan SKIPPED y no cuentan para el canario', () => {
    const list = [
      ...targets(2, TARGET),
      ...targets(4).map((t, i) => ({ ...t, tenantId: id(10 + i) })),
    ];
    const plan = planWaves(list, TARGET, {});
    expect(
      plan.filter((t) => t.state === 'SKIPPED').map((t) => t.tenantId),
    ).toEqual([id(0), id(1)]);
    expect(
      plan.find((t) => t.wave === 1 && t.state === 'PENDING')?.tenantId,
    ).toBe(id(10));
  });

  it('force incluye también a los actualizados', () => {
    expect(
      planWaves(targets(3, TARGET), TARGET, { force: true }).every(
        (t) => t.state === 'PENDING',
      ),
    ).toBe(true);
  });

  it('excluye cancelados y rechaza un canario fuera de rango', () => {
    const list: MigrationTarget[] = [
      { tenantId: id(0), status: 'CANCELLED', schemaVersion: null },
      { tenantId: id(1), status: 'PROVISIONING', schemaVersion: null },
    ];
    expect(planWaves(list, TARGET, {}).map((t) => t.tenantId)).toEqual([id(1)]);
    expect(() => planWaves(list, TARGET, { canaryRatio: 0 })).toThrow(
      MigrationJobError,
    );
  });
});

describe('TenantMigrationJob', () => {
  it('migra canario y resto, verifica y registra la versión', async () => {
    const store = new FakeStore(targets(25));
    const runner = new FakeRunner();
    const report = await job(store, runner).run(base);
    expect(report.succeeded).toHaveLength(25);
    expect(report.failed).toEqual([]);
    expect(report.aborted).toBe(false);
    expect(new Set(store.states.values())).toEqual(new Set(['SUCCEEDED']));
    expect(store.versions.get(id(24))).toBe(TARGET);
    expect(store.runs[0].finishedAt).toBeInstanceOf(Date);
    // El canario terminó antes de que empezara la ola 2.
    const canary = store.runs[0].plan
      .filter((t) => t.wave === 1)
      .map((t) => t.tenantId);
    expect(runner.deployed.slice(0, canary.length).sort()).toEqual(
      canary.sort(),
    );
  });

  it('si el canario falla, no toca al resto', async () => {
    const store = new FakeStore(targets(25));
    const runner = new FakeRunner((tenantId) =>
      tenantId === id(0)
        ? { ok: false, code: 'P3018', message: 'la migración falló' }
        : { ok: true },
    );
    const report = await job(store, runner).run(base);
    expect(report.aborted).toBe(true);
    expect(report.failed).toEqual([
      { tenantId: id(0), error: 'P3018: la migración falló' },
    ]);
    expect(runner.deployed).toEqual([id(0), id(1)]); // solo el canario (2 de 25)
    expect(
      [...store.states.values()].filter((s) => s === 'SKIPPED'),
    ).toHaveLength(23);
    expect(store.versions.has(id(0))).toBe(false);
    expect(store.runs[0].finishedAt).toBeInstanceOf(Date);
  });

  it('reintenta ante P1001 (cómputo despertando) y no ante otros errores', async () => {
    const store = new FakeStore(targets(2));
    const runner = new FakeRunner((tenantId, attempt) => {
      if (tenantId === id(0))
        return attempt < 3 ? { ok: false, code: 'P1001' } : { ok: true };
      return { ok: false, code: 'P1000', message: 'credenciales' };
    });
    const log: string[] = [];
    const report = await job(store, runner, log).run({
      ...base,
      canaryRatio: 1,
    });
    expect(report.succeeded).toEqual([id(0)]);
    expect(runner.deployed.filter((t) => t === id(0))).toHaveLength(3);
    expect(runner.deployed.filter((t) => t === id(1))).toHaveLength(1);
    expect(log.some((l) => l.includes('3 intentos'))).toBe(true);
  });

  it('deja de reintentar al llegar al máximo', async () => {
    const store = new FakeStore(targets(1));
    const runner = new FakeRunner(() => ({
      ok: false,
      code: 'P1001',
      message: 'no responde',
    }));
    const report = await job(store, runner).run({ ...base, maxAttempts: 2 });
    expect(runner.deployed).toHaveLength(2);
    expect(report.failed[0].error).toBe('P1001: no responde');
  });

  it('no repite el código cuando Prisma ya lo trae en el mensaje', async () => {
    const store = new FakeStore(targets(1));
    const runner = new FakeRunner(() => ({
      ok: false,
      code: 'P1000',
      message: 'Error: P1000: Authentication failed',
    }));
    const report = await job(store, runner).run(base);
    expect(report.failed[0].error).toBe('P1000: Authentication failed');
  });

  it('falla si la verificación no encuentra todas las migraciones', async () => {
    const store = new FakeStore(targets(1));
    const runner = new FakeRunner(undefined, () => [MIGRATIONS[0]]);
    const report = await job(store, runner).run(base);
    expect(report.failed[0].error).toContain('faltan 1 migraciones');
    expect(store.states.get(id(0))).toBe('FAILED');
    expect(store.versions.has(id(0))).toBe(false);
  });

  it('no despierta a los que ya están en la versión objetivo', async () => {
    const store = new FakeStore([...targets(3, TARGET)]);
    const runner = new FakeRunner();
    const report = await job(store, runner).run(base);
    expect(runner.deployed).toEqual([]);
    expect(report.skipped).toBe(3);
    expect(report.failed).toEqual([]);
  });

  it('dry-run solo planea', async () => {
    const store = new FakeStore(targets(5));
    const runner = new FakeRunner();
    const report = await job(store, runner).run({ ...base, dryRun: true });
    expect(report.runId).toBeNull();
    expect(report.plan).toHaveLength(5);
    expect(store.runs).toEqual([]);
    expect(runner.deployed).toEqual([]);
  });

  it('no arranca si hay una corrida sin terminar', async () => {
    const store = new FakeStore(targets(2));
    store.unfinished = [
      { id: 'run-viejo', startedAt: new Date('2026-12-08T10:00:00Z') },
    ];
    await expect(job(store, new FakeRunner()).run(base)).rejects.toThrow(
      'corrida sin terminar',
    );
    expect(store.runs).toEqual([]);
  });

  it('un error del resolver se guarda sin la cadena de conexión', async () => {
    const store = new FakeStore(targets(1));
    const failing = new TenantMigrationJob({
      store,
      runner: new FakeRunner(),
      resolver: {
        async resolveDirectDatabaseUrl() {
          throw new Error(
            'no conecta a postgresql://app:secret@ep-x.us-east-2.aws.neon.tech/neondb',
          );
        },
      },
      sleep: async () => undefined,
    });
    const report = await failing.run(base);
    expect(report.failed[0].error).not.toContain('secret');
    expect(report.failed[0].error).not.toContain('neon.tech');
    expect(store.outcomes.get(id(0))?.error).toContain('<url>');
  });

  it('rechaza opciones inválidas', async () => {
    const store = new FakeStore(targets(1));
    await expect(
      job(store, new FakeRunner()).run({ ...base, migrations: [] }),
    ).rejects.toThrow('No hay migraciones');
    await expect(
      job(store, new FakeRunner()).run({ ...base, concurrency: 0 }),
    ).rejects.toThrow('concurrencia');
  });
});

describe('sanitize', () => {
  const output = [
    'Loaded Prisma config from libs/backend/tenancy/prisma/tenant/prisma.config.ts.',
    'Datasource "db": PostgreSQL database "neondb", schema "public" at "ep-x-123.us-east-2.aws.neon.tech"',
    "Error: P1001: Can't reach database server at `ep-x-123.us-east-2.aws.neon.tech:5432`",
    'Migration "20261130220702_sync_rejection" failed',
    'url postgresql://app:secret@ep-x-123.us-east-2.aws.neon.tech/neondb',
  ].join('\n');

  it('quita URLs y hosts, y conserva el código y el nombre de la migración', () => {
    const summary = summarizeFailure(output);
    expect(summary).not.toContain('secret');
    expect(summary).not.toContain('neon.tech');
    expect(summary).toContain('P1001');
    expect(summary).toContain('20261130220702_sync_rejection');
    expect(summary).not.toContain('Loaded Prisma config');
    expect(prismaErrorCode(output)).toBe('P1001');
  });

  it('redacta hosts locales entre comillas', () => {
    expect(redactConnectionDetails('at "localhost:5432"')).toBe('at "<host>"');
  });

  it('corta los mensajes largos', () => {
    expect(
      summarizeFailure(`Error: ${'x'.repeat(2000)}`).length,
    ).toBeLessThanOrEqual(500);
  });
});

describe('TenantMigrationJob: revisión de datos después de migrar', () => {
  it('registra lo hallado sin marcar falla ni detener la ola', async () => {
    const store = new FakeStore(targets(25));
    const runner = new FakeRunner();
    const finding =
      'Rangos DIAN solapados (pudieron repetir consecutivos): POS_EQUIVALENT SETP: a (1-100) y b (50-200)';
    runner.findings = (tenantId) => (tenantId === id(0) ? [finding] : []);
    const log: string[] = [];
    const report = await job(store, runner, log).run(base);

    expect(report.failed).toEqual([]);
    expect(report.succeeded).toHaveLength(25);
    expect(report.needsReview).toEqual([
      { tenantId: id(0), findings: [finding] },
    ]);
    expect(store.outcomes.get(id(0))).toMatchObject({
      state: 'SUCCEEDED',
      reviewFindings: [finding],
    });
    expect(store.outcomes.get(id(1))?.reviewFindings).toEqual([]);
    expect(log).toContain(`    POR REVISAR: ${finding}`);
  });

  it('si la revisión falla, queda como hallazgo sin datos de conexión y el tenant sigue migrado', async () => {
    const store = new FakeStore(targets(1));
    const runner = new FakeRunner();
    // Así da `pg` el error: con la IP y el puerto, sin URL.
    runner.findings = () => new Error('connect ECONNREFUSED 52.14.201.7:5432');
    const report = await job(store, runner).run(base);

    expect(report.succeeded).toEqual([id(0)]);
    const [finding] = report.needsReview[0]?.findings ?? [];
    expect(finding).toMatch(/^No se pudieron revisar los datos/);
    expect(finding).not.toMatch(/52\.14|5432/);
    expect(store.versions.get(id(0))).toBe(TARGET);
  });

  it('no revisa un tenant cuya migración falló', async () => {
    const store = new FakeStore(targets(1));
    const runner = new FakeRunner(() => ({ ok: false, message: 'boom' }));
    const report = await job(store, runner).run(base);

    expect(report.failed).toHaveLength(1);
    expect(runner.reviewed).toEqual([]);
    expect(report.needsReview).toEqual([]);
  });

  it('si al plano de control le falta su migración, no toca ninguna base', async () => {
    const store = new FakeStore(targets(3));
    store.problem = 'Al plano de control le falta la migración 20261223130000_migration_review';
    const runner = new FakeRunner();
    await expect(job(store, runner).run(base)).rejects.toThrow(
      /20261223130000_migration_review/,
    );
    expect(runner.deployed).toEqual([]);
    expect(store.runs).toEqual([]);
  });
});
