// Prueba de concepto offline, fase 3 (docs/arquitectura.md §8):
// «dos cajas venden el mismo producto sin red y, al reconectar, el stock y los
// consecutivos cuadran». Resultados: docs/pruebas-de-concepto/offline.md.
//
// Uso (desde la raíz, con .env configurado; ver .env.example):
//   npx nx build app-backend
//   npx tsx --tsconfig tsconfig.base.json tools/offline-poc/simulation.ts
// Variables opcionales: SALES_PER_CAJA (100), OFFLINE_MINUTES (0; 60 para la
// hora completa), DROP_RATE (0.3), SEED (aleatoria; se imprime), PORT (3401).
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  EnvSingleTenantResolver,
  POC_TENANT_ID,
  TenantPrismaService,
  issuePairingCodeFromEnv,
} from '@mt-pos/backend-tenancy';
import { graphqlRequest, type FetchLike } from '@mt-pos/pos-sync';
import { registerLocalTenant } from '../../libs/backend/tenancy/src/testing/local-tenant';
import type { ClsService } from 'nestjs-cls';
import {
  POC_IDS,
  createTerminal,
  seedReferenceData,
} from '../../libs/backend/feature-sync/src/testing/poc-fixtures';
import { Caja } from './caja';
import { seededRandom } from './flaky-transport';
import { checkStockBalance, stockGaps, verify } from './verify';

const ROOT = join(import.meta.dirname, '../..');
if (existsSync(join(ROOT, '.env'))) process.loadEnvFile(join(ROOT, '.env'));

const SALES_PER_CAJA = Number(process.env['SALES_PER_CAJA'] ?? 100);
const OFFLINE_MINUTES = Number(process.env['OFFLINE_MINUTES'] ?? 0);
const DROP_RATE = Number(process.env['DROP_RATE'] ?? 0.3);
const SEED = Number(process.env['SEED'] ?? Math.floor(Math.random() * 2 ** 31));
const PORT = Number(process.env['PORT'] ?? 3401);
const GRAPHQL_URL = `http://localhost:${PORT}/api/graphql`;
const MIGRATIONS_DIR = join(ROOT, 'libs/pos/local-db/migrations');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (msg: string) =>
  console.log(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);

async function startBackend(): Promise<ChildProcess> {
  const main = join(ROOT, 'dist/apps/app-backend/main.js');
  if (!existsSync(main))
    throw new Error('Falta el build del backend: npx nx build app-backend');
  const child = spawn(process.execPath, [main], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT) },
    stdio: 'ignore',
  });
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(GRAPHQL_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ syncServerInfo { serverTime } }' }),
      });
      if (res.ok) return child;
    } catch {
      // aún no arranca
    }
    await sleep(500);
  }
  child.kill();
  throw new Error('El backend no respondió en 30 s');
}

/** Tenant de la simulación en el plano de control; su base es TENANT_DATABASE_URL. */
const SIM_TENANT_SLUG = 'offline-poc';
const SIM_OPERATOR = 'soporte@offline-poc.local';

interface Check {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

/** Código de error GraphQL de una petición que debe fallar ('' si no falló). */
async function errorCode(
  query: string,
  variables: Record<string, unknown>,
  field: string,
  headers: Record<string, string> = {},
): Promise<string> {
  try {
    await graphqlRequest(
      { url: GRAPHQL_URL, fetch: fetch as unknown as FetchLike },
      query,
      variables,
      field,
      headers,
    );
    return '';
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
}

/**
 * Autenticación de la caja (docs/arquitectura.md §5): sin token no se
 * sincroniza, un código no se usa dos veces y una caja no envía lotes de otra.
 */
async function authChecks(
  cajas: readonly Caja[],
  usedCode: string,
): Promise<Check[]> {
  const [a, b] = cajas;
  const push = `mutation SyncPush($input: SyncPushInput!) {
    syncPush(input: $input) { serverTime }
  }`;
  const batch = (terminalId: string) => ({
    input: {
      terminalId,
      deviceSentAt: new Date().toISOString(),
      appVersion: 'offline-poc',
      protocolVersion: 1,
      events: [],
    },
  });
  const credentialA = await a.credentials.load();
  const token = await graphqlRequest<{ accessToken: string }>(
    { url: GRAPHQL_URL, fetch: fetch as unknown as FetchLike },
    `mutation DeviceToken($input: DeviceTokenInput!) {
      deviceToken(input: $input) { accessToken }
    }`,
    {
      input: {
        deviceId: credentialA?.deviceId,
        deviceSecret: credentialA?.deviceSecret,
        appVersion: 'offline-poc',
      },
    },
    'deviceToken',
  );
  const noToken = await errorCode(push, batch(a.setup.terminalId), 'syncPush');
  const forged = await errorCode(push, batch(a.setup.terminalId), 'syncPush', {
    authorization: 'Bearer eyJhbGciOiJub25lIn0.e30.',
  });
  const otherTerminal = await errorCode(
    push,
    batch(b.setup.terminalId),
    'syncPush',
    { authorization: `Bearer ${token.accessToken}` },
  );
  const wrongSecret = await errorCode(
    `mutation DeviceToken($input: DeviceTokenInput!) {
      deviceToken(input: $input) { accessToken }
    }`,
    {
      input: {
        deviceId: a.setup.terminalId,
        deviceSecret: 'no-es-el-secreto',
        appVersion: 'offline-poc',
      },
    },
    'deviceToken',
  );
  const reused = await errorCode(
    `mutation PairDevice($input: DevicePairingInput!) {
      pairDevice(input: $input) { deviceId }
    }`,
    {
      input: { code: usedCode, platform: 'windows', appVersion: 'offline-poc' },
    },
    'pairDevice',
  );
  // Una caja sin base local canjea un código de --replace de la caja A:
  // se rechaza sin gastarlo, y la A conserva su credencial (sigue
  // sincronizando en el resto de la simulación).
  const replaceCode = (
    await issuePairingCodeFromEnv(process.env, {
      tenant: SIM_TENANT_SLUG,
      terminalId: a.setup.terminalId,
      operatorEmail: SIM_OPERATOR,
      replace: true,
    })
  ).code;
  const replaceWithoutData = await errorCode(
    `mutation PairDevice($input: DevicePairingInput!) {
      pairDevice(input: $input) { deviceId }
    }`,
    {
      input: {
        code: replaceCode,
        platform: 'windows',
        appVersion: 'offline-poc',
      },
    },
    'pairDevice',
  );
  return [
    {
      name: 'Un --replace no sirve a una caja sin base local',
      ok: replaceWithoutData === 'PAIRING_CODE_INVALID',
      detail: replaceWithoutData,
    },
    {
      name: 'syncPush sin token se rechaza',
      ok: noToken === 'UNAUTHENTICATED',
      detail: noToken,
    },
    {
      name: 'syncPush con un token sin firma se rechaza',
      ok: forged === 'UNAUTHENTICATED',
      detail: forged,
    },
    {
      name: 'La caja A no puede enviar lotes de la caja B',
      ok: otherTerminal === 'FORBIDDEN',
      detail: otherTerminal,
    },
    {
      name: 'Con un secreto errado no hay token',
      ok: wrongSecret === 'DEVICE_AUTH_FAILED',
      detail: wrongSecret,
    },
    {
      name: 'El código de emparejamiento no sirve dos veces',
      ok: reused === 'PAIRING_CODE_INVALID',
      detail: reused,
    },
  ];
}

async function main(): Promise<void> {
  for (const name of [
    'TENANT_DATABASE_URL',
    'CONTROL_PLANE_DATABASE_URL',
    'TENANT_SECRETS_KEYS',
    'ACCESS_TOKEN_KEYS',
  ]) {
    if (!process.env[name]) throw new Error(`Falta ${name} en .env`);
  }
  // El backend resuelve el tenant desde el token: la base de la simulación se
  // registra en el plano de control como un tenant más.
  const { tenantId } = await registerLocalTenant(process.env, {
    slug: SIM_TENANT_SLUG,
    databaseUrl: process.env['TENANT_DATABASE_URL'] as string,
    operatorEmail: SIM_OPERATOR,
  });
  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = join(tmpdir(), 'mt-pos-offline-poc', runId);
  mkdirSync(dir, { recursive: true });
  const random = seededRandom(SEED);

  log(
    `Ventas por caja: ${SALES_PER_CAJA}; minutos sin red: ${OFFLINE_MINUTES}; pérdida de respuestas: ${DROP_RATE * 100} %; semilla ${SEED}`,
  );
  const backend = await startBackend();
  log(`Backend en ${GRAPHQL_URL}`);

  const cls = { get: () => POC_TENANT_ID } as unknown as ClsService;
  const tenantPrisma = new TenantPrismaService(
    cls,
    new EnvSingleTenantResolver(process.env),
  );
  const prisma = await tenantPrisma.clientFor(POC_TENANT_ID);
  const cajas: Caja[] = [];
  const authResults: Check[] = [];
  let exitCode = 1;

  try {
    // 1. Servidor: datos de referencia y dos terminales, cada una con su rango DIAN.
    await seedReferenceData(prisma);
    const stockBaseline = await stockGaps(prisma);
    const variant = await prisma.productVariant.findUniqueOrThrow({
      where: { id: POC_IDS.variantId },
    });
    const method = await prisma.paymentMethod.findUniqueOrThrow({
      where: { id: POC_IDS.paymentMethodId },
    });
    for (const name of ['Caja A', 'Caja B']) {
      const t = await createTerminal(prisma, `${name} (simulación ${runId})`);
      const caja = new Caja(
        {
          name,
          dbPath: join(dir, `${name.replace(' ', '-')}.db`),
          keyHex: randomBytes(32).toString('hex'),
          migrationsDir: MIGRATIONS_DIR,
          graphqlUrl: GRAPHQL_URL,
          terminalId: t.terminalId,
          branchId: POC_IDS.branchId,
          warehouseId: POC_IDS.warehouseId,
          variant: {
            id: variant.id,
            sku: variant.sku,
            name: variant.name,
            price: variant.price.toFixed(2),
          },
          paymentMethod: {
            id: method.id,
            code: method.code,
            name: method.name,
            type: method.type,
          },
          numbering: {
            rangeId: t.numberingRangeId,
            prefix: t.prefix,
            rangeTo: 100000,
            validFrom: '2026-01-01',
            validTo: '2027-12-31',
          },
          cashierId: POC_IDS.cashierId,
        },
        random,
      );
      await caja.enroll();
      cajas.push(caja);
    }

    // 2. Enrolamiento con red: emparejamiento (código de un solo uso) y
    //    primera medición del reloj.
    let usedCode = '';
    for (const caja of cajas) {
      const issued = await issuePairingCodeFromEnv(process.env, {
        tenant: SIM_TENANT_SLUG,
        terminalId: caja.setup.terminalId,
        operatorEmail: SIM_OPERATOR,
        replace: false,
      });
      const credential = await caja.pair(issued.code);
      usedCode = issued.code;
      log(
        `${caja.setup.name} emparejada con ${issued.code} (tenant ${credential.tenantId === tenantId ? 'correcto' : 'EQUIVOCADO'}); reloj: ${await caja.worker.checkClock()}`,
      );
    }
    authResults.push(...(await authChecks(cajas, usedCode)));

    // 3. Se cae la red. Las dos cajas venden el mismo producto.
    for (const caja of cajas) caja.transport.mode = 'offline';
    const pauseMs =
      OFFLINE_MINUTES > 0 ? (OFFLINE_MINUTES * 60_000) / SALES_PER_CAJA : 0;
    log('Sin red: las dos cajas venden…');
    await Promise.all(
      cajas.map(async (caja) => {
        for (let i = 0; i < SALES_PER_CAJA; i++) {
          await caja.sell(1 + Math.floor(random() * 3));
          if (i % 10 === 0) await caja.worker.pushOnce(); // falla: no hay red
          if (pauseMs > 0) await sleep(pauseMs);
        }
      }),
    );
    for (const caja of cajas) {
      const [s] = await caja.query<{ n: number; contingency: number }>(
        'SELECT COUNT(*) AS n, SUM(is_contingency) AS contingency FROM sale',
      );
      log(
        `${caja.setup.name}: ${s?.n} ventas sin red (${s?.contingency} en contingencia); outbox ${JSON.stringify(await caja.outboxStatus())}`,
      );
    }

    // 4. Vuelve la red con fallas. La caja A se reinicia justo después de un
    //    lote cuya respuesta se perdió (el servidor lo aplicó; la caja no lo sabe).
    log(
      'Vuelve la red con fallas (respuesta perdida, lote cortado, envío duplicado)…',
    );
    for (const caja of cajas) {
      caja.transport.mode = 'flaky';
      caja.transport.dropRate = DROP_RATE;
    }
    const started = Date.now();
    const [cajaA] = cajas;
    await cajaA.worker.pushOnce(); // primera falla forzada: respuesta perdida
    cajaA.restart();
    log(
      `${cajaA.setup.name} reiniciada a mitad de la sincronización; outbox ${JSON.stringify(await cajaA.outboxStatus())}`,
    );

    for (let round = 0; round < 300; round++) {
      await Promise.all(cajas.map((c) => c.worker.drain()));
      const pending = (
        await Promise.all(cajas.map((c) => c.pendingEvents()))
      ).reduce((a, b) => a + b, 0);
      if (pending === 0) break;
      await sleep(100);
    }
    for (const caja of cajas) {
      const f = caja.transport.faults;
      log(
        `${caja.setup.name}: ${caja.transport.pushes} envíos (perdidas ${f.drop}, cortados ${f.partial}, duplicados ${f.duplicate}); outbox ${JSON.stringify(await caja.outboxStatus())}`,
      );
    }
    log(
      `Sincronización completa en ${((Date.now() - started) / 1000).toFixed(1)} s`,
    );

    // 5. Verificación contra Neon.
    const checks = [
      ...authResults,
      ...(await verify(prisma, cajas)),
      await checkStockBalance(
        prisma,
        stockBaseline,
        cajas.map((c) => c.setup.terminalId),
      ),
    ];
    console.log('\nResultado:');
    for (const c of checks)
      console.log(`  ${c.ok ? 'OK   ' : 'FALLA'} ${c.name} — ${c.detail}`);
    const ok = checks.every((c) => c.ok);
    console.log(
      `\n${ok ? 'PRUEBA SUPERADA' : 'PRUEBA FALLIDA'} (semilla ${SEED}; bases locales en ${dir})`,
    );
    exitCode = ok ? 0 : 1;
  } finally {
    for (const caja of cajas) caja.close();
    await tenantPrisma.onModuleDestroy();
    backend.kill();
  }
  process.exitCode = exitCode;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
