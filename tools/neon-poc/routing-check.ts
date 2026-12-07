// Verifica si el adaptador que enruta por tenant (prototipo) cruza
// datos entre tenants: consultas intercaladas en paralelo, consultas de modelo,
// transacciones interactivas con rollback y consultas sin tenant.
//
// Uso: npx tsx --tsconfig tsconfig.base.json tools/neon-poc/routing-check.ts
// Requiere los proyectos creados y migrados (`cli.ts migrate expand`).
import { join } from 'node:path';
import { Pool } from 'pg';
import { PrismaClient } from '../../libs/backend/tenancy/src/generated/tenant/client';
import { mapLimit, NeonApi, redact } from './neon-api';
import { loadState, requireEnv, saveResult } from './store';
import {
  tenantContext,
  TenantRoutingAdapterFactory,
} from './tenant-routing-adapter';

process.loadEnvFile(join(import.meta.dirname, '../../.env'));

const ID_SQL = 'SELECT system_identifier::text AS id FROM pg_control_system()';

async function main() {
  const { projects } = loadState();
  const api = new NeonApi(requireEnv('NEON_API_KEY'));
  const urls = new Map<string, string>();
  await mapLimit(projects, 5, async (p) =>
    urls.set(p.id, await api.connectionUri(p.id, true)),
  );

  // Identidad esperada de cada base, leída por fuera del adaptador.
  const expected = new Map<string, string>();
  await mapLimit(projects, 5, async (p) => {
    const pool = new Pool({ connectionString: urls.get(p.id), max: 1 });
    expected.set(p.id, (await pool.query<{ id: string }>(ID_SQL)).rows[0].id);
    await pool.end();
  });
  if (new Set(expected.values()).size !== projects.length) {
    throw new Error(
      'Dos proyectos con el mismo system_identifier: la verificación no sirve',
    );
  }

  const routed: { tenant: string; sql: string }[] = [];
  const factory = new TenantRoutingAdapterFactory(
    async (tenantId) => {
      const url = urls.get(tenantId);
      if (!url) throw new Error(`Tenant desconocido ${tenantId}`);
      return url;
    },
    2,
    (tenant, sql) => routed.push({ tenant, sql }),
  );
  const client = new PrismaClient({ adapter: factory });
  const checks: { name: string; ok: boolean; detail: string }[] = [];

  // 1. 400 consultas intercaladas entre tenants, 40 en paralelo.
  const calls = Array.from(
    { length: 400 },
    (_, i) => projects[(i * 7) % projects.length].id,
  );
  let wrong = 0;
  await mapLimit(calls, 40, (tenantId) =>
    tenantContext.run(tenantId, async () => {
      const rows = await client.$queryRawUnsafe<{ id: string }[]>(ID_SQL);
      if (rows[0].id !== expected.get(tenantId)) wrong++;
    }),
  );
  checks.push({
    name: 'Consultas intercaladas',
    ok: wrong === 0,
    detail: `${calls.length} consultas, ${wrong} en la base equivocada`,
  });

  // 2. Transacciones interactivas en paralelo: cada una inserta, ve su fila y
  //    hace rollback. Ningún otro tenant debe ver la fila, ni siquiera durante.
  let txWrong = 0;
  await mapLimit(projects, projects.length, (p) =>
    tenantContext.run(p.id, async () => {
      const marker = crypto.randomUUID();
      await client
        .$transaction(async (tx) => {
          await tx.$executeRaw`INSERT INTO "PocExpand" ("id") VALUES (${marker}::uuid)`;
          const id = await tx.$queryRawUnsafe<{ id: string }[]>(ID_SQL);
          if (id[0].id !== expected.get(p.id)) txWrong++;
          const seen = await tx.$queryRaw<
            { n: bigint }[]
          >`SELECT count(*) AS n FROM "PocExpand" WHERE "id" = ${marker}::uuid`;
          if (Number(seen[0].n) !== 1) txWrong++;
          throw new Error('rollback');
        })
        .catch((e: unknown) => {
          if (!(e instanceof Error && e.message === 'rollback')) throw e;
        });
      const after = await client.$queryRaw<
        { n: bigint }[]
      >`SELECT count(*) AS n FROM "PocExpand" WHERE "id" = ${marker}::uuid`;
      if (Number(after[0].n) !== 0) txWrong++;
    }),
  );
  checks.push({
    name: 'Transacciones con rollback',
    ok: txWrong === 0,
    detail: `${projects.length} en paralelo, ${txWrong} anomalías`,
  });

  const [a, b] = projects.map((p) => p.id);

  // 3. findUnique de dos tenants en el mismo instante. Prisma junta los
  //    findUnique de un mismo cliente en un solo SQL (dataloader): si el lote
  //    sale con el contexto del primero, el otro tenant lee la base ajena.
  routed.length = 0;
  await Promise.all(
    [a, a, b, b].map((t, i) =>
      tenantContext.run(
        t,
        async () =>
          await client.product.findUnique({
            where: { id: `00000000-0000-7000-8000-00000000000${i}` },
          }),
      ),
    ),
  );
  const toB = routed.filter((r) => r.tenant === b).length;
  checks.push({
    name: 'findUnique en lote',
    ok: toB > 0,
    detail: `${routed.length} SQL: ${routed.length - toB} a A, ${toB} a B (las búsquedas de B debían ir a B)`,
  });

  // 4. Las consultas de modelo de Prisma son perezosas: corren al esperarlas,
  //    con el contexto de quien espera, no de quien las creó.
  routed.length = 0;
  const lazy = tenantContext.run(a, () => client.product.count());
  await tenantContext.run(b, async () => await lazy);
  const lazyTenant = routed[0]?.tenant;
  checks.push({
    name: 'Promesa creada en A, esperada en B',
    ok: lazyTenant === a,
    detail: `se ejecutó en ${lazyTenant === a ? 'A' : 'B'}`,
  });

  // 5. Sin tenant en el contexto, la consulta falla (no hay base por defecto).
  const orphan = await client.$queryRaw`SELECT 1`.then(
    () => 'respondió',
    (e: unknown) => (e instanceof Error ? e.message : String(e)),
  );
  checks.push({
    name: 'Consulta sin tenant',
    ok: orphan.includes('sin tenant'),
    detail: orphan.slice(0, 120),
  });

  await client.$disconnect();
  await factory.adapter.dispose();
  for (const c of checks)
    console.log(`${c.ok ? 'OK   ' : 'FALLA'} ${c.name}: ${c.detail}`);
  console.log(`Resultado en ${saveResult('routing-check', checks)}`);
  if (checks.some((c) => !c.ok)) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(redact(String(error instanceof Error ? error.stack : error)));
  process.exit(1);
});
