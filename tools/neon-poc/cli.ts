// Prueba de concepto Neon + Prisma (docs/arquitectura.md §5 y §8).
// Uso: npx tsx --tsconfig tsconfig.base.json tools/neon-poc/cli.ts <comando>
// Comandos y variables en tools/neon-poc/README.md.
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../libs/backend/tenancy/src/generated/tenant/client';
import { mapLimit, NeonApi, NeonApiError, redact } from './neon-api';
import {
  DATA_DIR,
  loadState,
  PREFIX,
  type ProvisionedProject,
  requireEnv,
  saveResult,
  saveState,
  summarize,
} from './store';

const ROOT = join(import.meta.dirname, '../..');
process.loadEnvFile(join(ROOT, '.env'));

const api = new NeonApi(requireEnv('NEON_API_KEY'));
const REGION = process.env['REGION'] ?? 'aws-us-east-2';
const intEnv = (name: string, fallback: number) =>
  process.env[name] ? Number(process.env[name]) : fallback;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const elapsed = (start: number) => Math.round(performance.now() - start);

/**
 * Cliente nuevo + `SELECT 1` + segunda consulta. Mide lo que vive una
 * petición del backend cuando el pool no tiene conexiones abiertas.
 */
async function timeQueries(url: string) {
  const client = new PrismaClient({
    adapter: new PrismaPg({ connectionString: url }),
  });
  try {
    let start = performance.now();
    await client.$queryRaw`SELECT 1`;
    const first = elapsed(start);
    start = performance.now();
    await client.$queryRaw`SELECT 1`;
    return { first, second: elapsed(start) };
  } finally {
    await client.$disconnect();
  }
}

// --- provision ---------------------------------------------------------------

async function provision(target: number) {
  const state = loadState();
  const missing = target - state.projects.length;
  if (missing <= 0) {
    console.log(
      `Ya hay ${state.projects.length} proyectos (objetivo ${target}).`,
    );
    return;
  }
  const suspend = process.env['SUSPEND_SECONDS']
    ? Number(process.env['SUSPEND_SECONDS'])
    : undefined;
  const concurrency = intEnv('CONCURRENCY', 5);
  console.log(
    `Creando ${missing} proyectos en ${REGION} (${concurrency} en paralelo)...`,
  );
  const startIndex = state.projects.length;
  const errors: string[] = [];
  let stop = false;
  const wallStart = performance.now();

  await mapLimit(
    Array.from({ length: missing }, (_, i) => startIndex + i),
    concurrency,
    async (index) => {
      if (stop) return;
      const name = `${PREFIX}${String(index + 1).padStart(3, '0')}`;
      try {
        let start = performance.now();
        const project = await api.createProject({
          name,
          regionId: REGION,
          suspendTimeoutSeconds: suspend,
        });
        const createMs = elapsed(start);
        await api.waitForOperations(project.id);
        const readyMs = elapsed(start);
        start = performance.now();
        const { first } = await timeQueries(
          await api.connectionUri(project.id, true),
        );
        const record: ProvisionedProject = {
          id: project.id,
          name,
          regionId: REGION,
          createMs,
          readyMs,
          firstQueryMs: first,
        };
        state.projects.push(record);
        saveState(state); // se guarda uno a uno: una falla no pierde ids
        console.log(
          `  ${name} ${project.id}: creado ${createMs} ms, listo ${readyMs} ms, 1.ª consulta ${first} ms`,
        );
      } catch (error) {
        const message = redact(
          String(error instanceof Error ? error.message : error),
        );
        errors.push(`${name}: ${message}`);
        console.error(`  ${name}: ${message}`);
        // Límite del plan u otro 4xx: no tiene sentido seguir intentando.
        if (error instanceof NeonApiError && error.status < 500) stop = true;
      }
    },
  );

  const wallMs = elapsed(wallStart);
  const created = state.projects.slice(startIndex);
  const result = {
    region: REGION,
    concurrency,
    requested: missing,
    created: created.length,
    wallMs,
    createMs: summarize(created.map((p) => p.createMs)),
    readyMs: summarize(created.map((p) => p.readyMs)),
    firstQueryMs: summarize(created.map((p) => p.firstQueryMs)),
    errors,
  };
  console.log(JSON.stringify(result, null, 2));
  console.log(`Resultado en ${saveResult('provision', result)}`);
  if (errors.length) process.exitCode = 1;
}

// --- migrate -----------------------------------------------------------------

const MIGRATIONS_DIR = join(
  ROOT,
  'libs/backend/tenancy/prisma/tenant/migrations',
);
const PRISMA_CONFIG = join(
  ROOT,
  'libs/backend/tenancy/prisma/tenant/prisma.config.ts',
);
const PRISMA_CLI = join(ROOT, 'node_modules/prisma/build/index.js');

const EXPAND_DIR = join(DATA_DIR, 'migrations-expand');
const EXPAND_CONFIG = join(import.meta.dirname, 'prisma.expand.config.ts');

/**
 * Migración típica de expand/contract (pocas sentencias, compatible con cajas
 * viejas): columna opcional, tabla nueva e índice. Se aplica sobre una copia de
 * las migraciones reales para no tocar el esquema del repo.
 */
const EXPAND_SQL = `-- Migración expand sintética de la prueba de Neon (no existe en el repo).
ALTER TABLE "Product" ADD COLUMN "pocNote" TEXT;
CREATE TABLE "PocExpand" ("id" UUID NOT NULL, "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(), CONSTRAINT "PocExpand_pkey" PRIMARY KEY ("id"));
CREATE INDEX "PocExpand_createdAt_idx" ON "PocExpand"("createdAt");
`;

function prepareExpandMigrations(): void {
  rmSync(EXPAND_DIR, { recursive: true, force: true });
  cpSync(MIGRATIONS_DIR, EXPAND_DIR, { recursive: true });
  const dir = join(EXPAND_DIR, '29991231000000_poc_expand');
  mkdirSync(dir);
  writeFileSync(join(dir, 'migration.sql'), EXPAND_SQL);
}

/**
 * `prisma migrate deploy` contra un tenant, como lo hará el job del plano de
 * control. La URL directa entra por el entorno del proceso hijo (gana sobre
 * .env) y nunca se imprime; la salida solo se guarda, limpia, si falla.
 */
function migrateDeploy(
  directUrl: string,
  config: string,
): Promise<{ ok: boolean; output: string; applied: number }> {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [PRISMA_CLI, 'migrate', 'deploy', '--config', config],
      {
        cwd: ROOT,
        env: { ...process.env, TENANT_DATABASE_URL_DIRECT: directUrl },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    child.on('close', (code) =>
      resolve({
        ok: code === 0,
        output: redact(output).slice(-800),
        // Prisma lista cada migración aplicada con su migration.sql.
        applied: output.match(/migration\.sql/g)?.length ?? 0,
      }),
    );
  });
}

/** Migraciones terminadas del tenant (tabla de Prisma). */
async function appliedMigrations(pooledUrl: string): Promise<Set<string>> {
  const client = new PrismaClient({
    adapter: new PrismaPg({ connectionString: pooledUrl }),
  });
  try {
    const rows = await client.$queryRaw<{ name: string }[]>`
      SELECT migration_name AS name FROM _prisma_migrations
      WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
    return new Set(rows.map((r) => r.name));
  } finally {
    await client.$disconnect();
  }
}

async function migrate(set: 'repo' | 'expand') {
  const { projects } = loadState();
  if (!projects.length)
    throw new Error('No hay proyectos: corre provision primero');
  if (set === 'expand') prepareExpandMigrations();
  const dir = set === 'expand' ? EXPAND_DIR : MIGRATIONS_DIR;
  const config = set === 'expand' ? EXPAND_CONFIG : PRISMA_CONFIG;
  // Todas las del conjunto deben estar; puede haber más (la expand sintética).
  const expectedNames = readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
  const expected = expectedNames.length;
  const concurrency = intEnv('MIGRATE_CONCURRENCY', 10);
  const canary = Math.max(1, Math.ceil(projects.length * 0.05));
  const waves = [projects.slice(0, canary), projects.slice(canary)].filter(
    (w) => w.length,
  );
  console.log(
    `Migrando ${projects.length} tenants a ${expected} migraciones: canario ${canary}, luego ${projects.length - canary} (${concurrency} en paralelo)`,
  );

  const perTenant: {
    id: string;
    wave: number;
    ms: number;
    ok: boolean;
    attempts: number;
    /** Migraciones que aplicó esta corrida (0 = no tenía nada pendiente). */
    applied: number;
    error?: string;
  }[] = [];
  const waveMs: number[] = [];
  const totalStart = performance.now();
  for (const [waveIndex, wave] of waves.entries()) {
    const waveStart = performance.now();
    await mapLimit(wave, concurrency, async (project) => {
      // Un cómputo suspendido tarda en despertar: más tiempo de conexión y
      // reintento ante P1001 (no se alcanzó el servidor). Sin esto, la primera
      // corrida falló en 1 de 10 tenants.
      const direct = new URL(await api.connectionUri(project.id, false));
      direct.searchParams.set('connect_timeout', '30');
      const start = performance.now();
      let result = await migrateDeploy(direct.toString(), config);
      let attempts = 1;
      while (!result.ok && result.output.includes('P1001') && attempts < 3) {
        attempts++;
        await sleep(5_000);
        result = await migrateDeploy(direct.toString(), config);
      }
      const { ok, output, applied } = result;
      const ms = elapsed(start);
      perTenant.push({
        id: project.id,
        wave: waveIndex + 1,
        ms,
        ok,
        attempts,
        applied,
        ...(ok ? {} : { error: output }),
      });
      console.log(
        `  ola ${waveIndex + 1} ${project.name}: ${ok ? 'ok' : 'FALLÓ'} ${ms} ms${attempts > 1 ? ` (${attempts} intentos)` : ''}`,
      );
    });
    waveMs.push(elapsed(waveStart));

    // Verificación antes de seguir: cada tenant de la ola tiene todas las migraciones.
    const bad: string[] = [];
    await mapLimit(wave, concurrency, async (project) => {
      const names = await appliedMigrations(
        await api.connectionUri(project.id, true),
      );
      const missing = expectedNames.filter((n) => !names.has(n));
      if (missing.length) {
        bad.push(`${project.name}: faltan ${missing.join(', ')}`);
      }
    });
    if (bad.length || perTenant.some((t) => !t.ok)) {
      console.error(`Ola ${waveIndex + 1} con fallas; no se sigue:`, bad);
      process.exitCode = 1;
      break;
    }
    console.log(
      `Ola ${waveIndex + 1} verificada: ${wave.length} tenants con ${expected} migraciones`,
    );
  }

  const result = {
    set,
    tenants: projects.length,
    expectedMigrations: expected,
    concurrency,
    totalMs: elapsed(totalStart),
    waveMs,
    perTenantMs: summarize(perTenant.filter((t) => t.ok).map((t) => t.ms)),
    // Separados: los que aplicaron algo y los que no tenían nada pendiente.
    appliedMs: summarize(
      perTenant.filter((t) => t.ok && t.applied > 0).map((t) => t.ms),
    ),
    noopMs: summarize(
      perTenant.filter((t) => t.ok && t.applied === 0).map((t) => t.ms),
    ),
    retried: perTenant.filter((t) => t.attempts > 1).length,
    failed: perTenant.filter((t) => !t.ok),
  };
  console.log(
    JSON.stringify({ ...result, failed: result.failed.length }, null, 2),
  );
  console.log(`Resultado en ${saveResult(`migrate-${set}`, result)}`);
}

// --- cold-start --------------------------------------------------------------

async function coldStart(sampleSize: number) {
  const { projects } = loadState();
  const step = Math.max(1, Math.floor(projects.length / sampleSize));
  const sample = projects.filter((_, i) => i % step === 0).slice(0, sampleSize);
  console.log(`Esperando a que se suspendan ${sample.length} proyectos...`);
  const waitStart = performance.now();
  const maxWait = intEnv('MAX_WAIT_MINUTES', 20) * 60_000;
  for (;;) {
    const states = await mapLimit(sample, 5, async (p) =>
      (await api.endpoints(p.id)).every((e) => e.current_state === 'idle'),
    );
    const idle = states.filter(Boolean).length;
    console.log(
      `  ${idle}/${sample.length} suspendidos (${Math.round(elapsed(waitStart) / 1000)} s)`,
    );
    if (idle === sample.length) break;
    if (performance.now() - waitStart > maxWait) {
      throw new Error('Los proyectos no se suspendieron a tiempo');
    }
    await sleep(30_000);
  }

  // En serie: que una medición no comparta red ni CPU con otra.
  const rows: {
    name: string;
    coldFirst: number;
    coldSecond: number;
    warmFirst: number;
    warmSecond: number;
  }[] = [];
  for (const project of sample) {
    const url = await api.connectionUri(project.id, true);
    const cold = await timeQueries(url);
    const warm = await timeQueries(url); // conexión nueva, cómputo ya despierto
    rows.push({
      name: project.name,
      coldFirst: cold.first,
      coldSecond: cold.second,
      warmFirst: warm.first,
      warmSecond: warm.second,
    });
    console.log(
      `  ${project.name}: frío ${cold.first} ms (luego ${cold.second}), tibio ${warm.first} ms (luego ${warm.second})`,
    );
  }
  const result = {
    sample: rows.length,
    coldFirstMs: summarize(rows.map((r) => r.coldFirst)),
    coldSecondMs: summarize(rows.map((r) => r.coldSecond)),
    warmFirstMs: summarize(rows.map((r) => r.warmFirst)),
    warmSecondMs: summarize(rows.map((r) => r.warmSecond)),
    rows,
  };
  console.log(JSON.stringify({ ...result, rows: undefined }, null, 2));
  console.log(`Resultado en ${saveResult('cold-start', result)}`);
}

// --- limit -------------------------------------------------------------------

/** Intenta crear un proyecto más y reporta qué responde Neon; si se crea, lo borra. */
async function limit() {
  const name = `${PREFIX}limit-check`;
  try {
    const project = await api.createProject({ name, regionId: REGION });
    console.log(
      `Se pudo crear ${project.id}: el límite no se alcanzó. Borrándolo...`,
    );
    await api.waitForOperations(project.id);
    await api.deleteProject(project.id);
    saveResult('limit', { reached: false });
  } catch (error) {
    if (!(error instanceof NeonApiError)) throw error;
    console.log(`Neon rechazó el proyecto: ${error.message}`);
    saveResult('limit', {
      reached: true,
      status: error.status,
      message: error.message,
    });
  }
}

// --- status / cleanup --------------------------------------------------------

async function status() {
  const remote = await api.listProjects(PREFIX);
  const { projects } = loadState();
  console.log(
    `Proyectos ${PREFIX}* en Neon: ${remote.length}; en el estado local: ${projects.length}`,
  );
}

async function cleanup(confirmed: boolean) {
  const remote = await api.listProjects(PREFIX);
  console.log(`Proyectos ${PREFIX}* en Neon: ${remote.length}`);
  if (!remote.length) return;
  if (!confirmed) {
    console.log(
      remote
        .slice(0, 10)
        .map((p) => `  ${p.name} ${p.id}`)
        .join('\n'),
    );
    console.log(
      'Para borrarlos: cleanup --yes. Solo toca proyectos con ese prefijo.',
    );
    return;
  }
  const deleted = new Set<string>();
  await mapLimit(remote, intEnv('CONCURRENCY', 5), async (p) => {
    if (!p.name.startsWith(PREFIX)) return; // doble seguro
    await api.deleteProject(p.id);
    deleted.add(p.id);
    console.log(`  borrado ${p.name} ${p.id}`);
  });
  const state = loadState();
  state.projects = state.projects.filter((p) => !deleted.has(p.id));
  saveState(state);
  console.log(
    `Borrados ${deleted.size}. Quedan en el estado local: ${state.projects.length}`,
  );
}

// --- main --------------------------------------------------------------------

const [command, arg] = process.argv.slice(2);
const commands: Record<string, () => Promise<void>> = {
  provision: () => provision(Number(arg ?? 10)),
  migrate: () => migrate(arg === 'expand' ? 'expand' : 'repo'),
  'cold-start': () => coldStart(Number(arg ?? 20)),
  limit,
  status,
  cleanup: () => cleanup(arg === '--yes'),
};
const run = command ? commands[command] : undefined;
if (!run) {
  console.error(
    `Comandos: ${Object.keys(commands).join(', ')}, y memory.ts aparte`,
  );
  process.exit(2);
}
run().catch((error: unknown) => {
  console.error(redact(String(error instanceof Error ? error.stack : error)));
  process.exit(1);
});
