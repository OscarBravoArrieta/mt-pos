// Memoria de muchos PrismaClient en un proceso (docs/arquitectura.md §5).
// Usa el TenantPrismaService real con un resolver que pide la URL a la API de
// Neon: el mismo camino que tendrá el resolver del plano de control.
//
// Uso: npx tsx --expose-gc --tsconfig tsconfig.base.json tools/neon-poc/memory.ts [50,200,500] [per-client|routing]
// - per-client: un PrismaClient por tenant (diseño actual, docs/arquitectura.md §5).
// - routing: un solo PrismaClient con el adaptador que enruta por tenant (prototipo).
// Con menos proyectos que clientes, varios tenants apuntan al mismo proyecto:
// la memoria que se mide es la del proceso, no la del servidor.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import {
  TenantConnectionResolver,
  TenantPrismaService,
} from '@mt-pos/backend-tenancy';
import type { ClsService } from 'nestjs-cls';
import { PrismaClient } from '../../libs/backend/tenancy/src/generated/tenant/client';
import { mapLimit, NeonApi, redact } from './neon-api';
import {
  tenantContext,
  TenantRoutingAdapterFactory,
} from './tenant-routing-adapter';
import { loadState, requireEnv, saveResult } from './store';

process.loadEnvFile(join(import.meta.dirname, '../../.env'));

const gc = (globalThis as { gc?: () => void }).gc;
if (!gc) {
  console.error('Falta --expose-gc (ver README)');
  process.exit(2);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MB = (bytes: number) => Math.round((bytes / 1024 / 1024) * 10) / 10;

async function snapshot() {
  for (let i = 0; i < 3; i++) {
    gc!();
    await sleep(200);
  }
  const m = process.memoryUsage();
  return {
    rssMB: MB(m.rss),
    heapUsedMB: MB(m.heapUsed),
    externalMB: MB(m.external),
    privateMB: privateMB(),
  };
}

/**
 * Memoria privada comprometida del proceso. En Windows el RSS es el working
 * set (el sistema lo recorta) y ni el heap ni `external` cuentan la memoria de
 * las instancias WebAssembly del compilador de consultas de Prisma.
 */
function privateMB(): number | undefined {
  if (process.platform !== 'win32') return undefined;
  const out = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `(Get-Process -Id ${process.pid}).PrivateMemorySize64`,
    ],
    { encoding: 'utf8' },
  );
  return MB(Number(out.trim()));
}

class MapResolver extends TenantConnectionResolver {
  constructor(private readonly urls: Map<string, string>) {
    super();
  }
  async resolveDatabaseUrl(tenantId: string): Promise<string> {
    const url = this.urls.get(tenantId);
    if (!url) throw new Error(`Tenant desconocido: ${tenantId}`);
    return url;
  }
}

async function main() {
  const steps = (process.argv[2] ?? '50,200,500').split(',').map(Number);
  const { projects } = loadState();
  if (!projects.length)
    throw new Error('No hay proyectos: corre provision primero');
  const api = new NeonApi(requireEnv('NEON_API_KEY'));

  // URLs primero (solo en memoria), para que no cuenten como memoria de clientes.
  const projectUrls = await mapLimit(projects, 5, (p) =>
    api.connectionUri(p.id, true),
  );
  const max = Math.max(...steps);
  const urls = new Map<string, string>();
  for (let i = 0; i < max; i++)
    urls.set(`tenant-${i}`, projectUrls[i % projects.length]);

  // clientFor() no usa el contexto de la petición.
  const mode = process.argv[3] === 'routing' ? 'routing' : 'per-client';
  const resolver = new MapResolver(urls);
  // Sin tope efectivo: la medición necesita todos los clientes abiertos a la vez.
  const service = new TenantPrismaService({} as ClsService, resolver, {
    maxClients: Number.MAX_SAFE_INTEGER,
    evictionGraceMs: 0,
  });
  const factory = new TenantRoutingAdapterFactory((id) =>
    resolver.resolveDatabaseUrl(id),
  );
  const shared =
    mode === 'routing' ? new PrismaClient({ adapter: factory }) : undefined;
  console.log('Modo:', mode);
  const baseline = await snapshot();
  console.log('Base (sin clientes):', baseline);

  const rows: ({ clients: number; createMs: number } & Awaited<
    ReturnType<typeof snapshot>
  >)[] = [];
  let opened = 0;
  for (const target of steps) {
    const ids = Array.from(
      { length: target - opened },
      (_, i) => `tenant-${opened + i}`,
    );
    const start = performance.now();
    await mapLimit(ids, 20, async (id) => {
      if (shared) {
        // El await va dentro del contexto: las consultas de Prisma son perezosas.
        await tenantContext.run(
          id,
          async () => await shared.$queryRaw`SELECT 1`,
        ); // abre el pool del tenant
      } else {
        const client = await service.clientFor(id);
        await client.$queryRaw`SELECT 1`; // abre la conexión del pool
      }
    });
    const createMs = Math.round(performance.now() - start);
    opened = target;
    const snap = await snapshot();
    rows.push({ clients: target, ...snap, createMs });
    console.log(
      `${target} clientes con conexión abierta:`,
      snap,
      `(${createMs} ms)`,
    );
  }

  // pg cierra conexiones inactivas a los 10 s: memoria con clientes en caché sin conexión.
  await sleep(15_000);
  const idle = await snapshot();
  console.log(`${opened} clientes tras 15 s sin uso:`, idle);

  const perClient = rows.slice(1).map((row, i) => ({
    from: rows[i].clients,
    to: row.clients,
    rssKBPerClient: Math.round(
      ((row.rssMB - rows[i].rssMB) * 1024) / (row.clients - rows[i].clients),
    ),
    heapKBPerClient: Math.round(
      ((row.heapUsedMB - rows[i].heapUsedMB) * 1024) /
        (row.clients - rows[i].clients),
    ),
  }));
  const result = {
    mode,
    projects: projects.length,
    baseline,
    rows,
    idleAfter15s: idle,
    perClient,
  };
  console.log(JSON.stringify({ perClient, idleAfter15s: idle }, null, 2));
  console.log(`Resultado en ${saveResult(`memory-${mode}`, result)}`);
  await service.onModuleDestroy();
  await shared?.$disconnect();
  await factory.adapter.dispose();
}

main().catch((error: unknown) => {
  console.error(redact(String(error instanceof Error ? error.stack : error)));
  process.exit(1);
});
