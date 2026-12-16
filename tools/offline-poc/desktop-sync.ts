// Dos cajas de escritorio contra el backend real: Electron, base cifrada,
// credencial en safeStorage y el arranque del sync de app-pos-desktop. Las
// cajas empiezan vacías y se enrolan por syncPull. Cierra
// la salvedad «Cajas Electron» de docs/pruebas-de-concepto/offline.md.
//
// Uso (desde la raíz, con .env configurado; ver .env.example):
//   npx nx build app-backend
//   npx tsx --tsconfig tsconfig.base.json tools/offline-poc/desktop-sync.ts
// Variables opcionales: SALES (5 por tanda), PORT (3402).
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  EnvSingleTenantResolver,
  POC_TENANT_ID,
  TenantPrismaService,
  issuePairingCodeFromEnv,
} from '@mt-pos/backend-tenancy';
import type { ClsService } from 'nestjs-cls';
import { registerLocalTenant } from '../../libs/backend/tenancy/src/testing/local-tenant';
import {
  POC_BARCODES,
  POC_BARCODE_IDS,
  POC_CASHIER_PIN,
  POC_IDS,
  POC_TAX_IDS,
  createTerminal,
  seedBarcodes,
  seedCashier,
  seedReferenceData,
  seedTaxedProducts,
} from '../../libs/backend/feature-sync/src/testing/poc-fixtures';
import type { CajaSetup } from './caja';
import type { Check } from './verify';

const ROOT = join(import.meta.dirname, '../..');
if (existsSync(join(ROOT, '.env'))) process.loadEnvFile(join(ROOT, '.env'));

const SALES = Number(process.env['SALES'] ?? 5);
const PORT = Number(process.env['PORT'] ?? 3402);
const GRAPHQL_URL = `http://localhost:${PORT}/api/graphql`;
const TENANT_SLUG = 'offline-poc';
const OPERATOR = 'soporte@offline-poc.local';
const BUNDLE = join(ROOT, 'tmp/offline-poc/desktop-sync-caja.cjs');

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
        body: JSON.stringify({ query: '{ __typename }' }),
      });
      if (res.ok) return child;
    } catch {
      // todavía arrancando
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  child.kill();
  throw new Error('El backend no arrancó');
}

/** Empaqueta la caja para Electron, como el smoke (README). */
function bundleCaja(): void {
  const esbuild = createRequire(import.meta.url).resolve('esbuild/bin/esbuild');
  const result = spawnSync(
    process.execPath,
    [
      esbuild,
      'tools/offline-poc/desktop-sync-caja.ts',
      '--bundle',
      '--platform=node',
      '--format=cjs',
      '--external:electron',
      '--external:better-sqlite3-multiple-ciphers',
      '--tsconfig=tsconfig.base.json',
      `--outfile=${BUNDLE}`,
      '--log-level=warning',
    ],
    { cwd: ROOT, stdio: 'inherit' },
  );
  if (result.status !== 0) throw new Error('No se pudo empaquetar la caja');
}

/** Si la terminal trae ELECTRON_RUN_AS_NODE, Electron arrancaría como Node. */
function withoutRunAsNode(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy = { ...env };
  delete copy['ELECTRON_RUN_AS_NODE'];
  return copy;
}

/**
 * Corre una caja en su propio proceso de Electron y devuelve sus
 * comprobaciones. Cuando la caja pide el cambio de precio, espera a
 * `newPrice` y se lo deja en `price.txt`, en la carpeta de la caja.
 */
function runCaja(
  name: string,
  setup: CajaSetup,
  code: string,
  dir: string,
  onReady: () => Promise<string>,
) {
  const electron = createRequire(import.meta.url)('electron') as string;
  return new Promise<Check[]>((resolve) => {
    const child = spawn(electron, [BUNDLE], {
      cwd: ROOT,
      env: {
        ...withoutRunAsNode(process.env),
        CAJA_DIR: dir,
        CAJA_SETUP: JSON.stringify(setup),
        PAIRING_CODE: code,
        POS_BACKEND_URL: GRAPHQL_URL,
        SALES: String(SALES),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d: Buffer) => {
      const text = d.toString();
      out += text;
      for (const line of text.split(/\r?\n/)) {
        if (line.startsWith('STEP ')) log(`${name}: ${line.slice(5)}`);
      }
      if (text.includes('READY_FOR_PRICE')) {
        void onReady().then((price) =>
          writeFileSync(join(dir, 'price.txt'), price),
        );
      }
    });
    child.stderr.on('data', (d: Buffer) => (out += d.toString()));
    child.on('close', () => {
      const line = out.split(/\r?\n/).find((l) => l.startsWith('RESULT '));
      if (!line) {
        resolve([
          {
            name: `${name}: terminó sin resultado`,
            ok: false,
            detail: out.slice(-2000),
          },
        ]);
        return;
      }
      const checks = JSON.parse(line.slice('RESULT '.length)) as Check[];
      resolve(checks.map((c) => ({ ...c, name: `${name}: ${c.name}` })));
    });
  });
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
  await registerLocalTenant(process.env, {
    slug: TENANT_SLUG,
    databaseUrl: process.env['TENANT_DATABASE_URL'] as string,
    operatorEmail: OPERATOR,
  });
  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = join(tmpdir(), 'mt-pos-desktop-sync', runId);
  mkdirSync(dir, { recursive: true });

  bundleCaja();
  const backend = await startBackend();
  log(`Backend en ${GRAPHQL_URL}`);
  const cls = { get: () => POC_TENANT_ID } as unknown as ClsService;
  const tenantPrisma = new TenantPrismaService(
    cls,
    new EnvSingleTenantResolver(process.env),
  );
  let exitCode = 1;
  try {
    const prisma = await tenantPrisma.clientFor(POC_TENANT_ID);
    await seedReferenceData(prisma);
    await seedTaxedProducts(prisma);
    await seedBarcodes(prisma);
    await seedCashier(prisma);
    const variant = await prisma.productVariant.findUniqueOrThrow({
      where: { id: POC_IDS.variantId },
    });
    const method = await prisma.paymentMethod.findUniqueOrThrow({
      where: { id: POC_IDS.paymentMethodId },
    });

    const cajas = await Promise.all(
      ['Caja A', 'Caja B'].map(async (name) => {
        const t = await createTerminal(prisma, `${name} (escritorio ${runId})`);
        const setup: CajaSetup = {
          name,
          dbPath: '',
          keyHex: '',
          migrationsDir: join(ROOT, 'libs/pos/local-db/migrations'),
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
          taxed: {
            gaseosaVariantId: POC_TAX_IDS.gaseosaVariantId,
            bolsaVariantId: POC_TAX_IDS.bolsaVariantId,
          },
          scanned: [
            POC_BARCODES.aguaEan,
            POC_BARCODES.aguaPack,
            POC_BARCODES.tomateLabel,
          ],
          cashierPin: POC_CASHIER_PIN,
        };
        const issued = await issuePairingCodeFromEnv(process.env, {
          tenant: TENANT_SLUG,
          terminalId: t.terminalId,
          operatorEmail: OPERATOR,
          replace: false,
        });
        const cajaDir = join(dir, name.replace(' ', '-'));
        mkdirSync(cajaDir, { recursive: true });
        return { name, setup, code: issued.code, dir: cajaDir };
      }),
    );

    // Cuando las dos cajas están al día, el precio cambia una vez en el
    // servidor (como desde app-admin) y cada caja debe recibirlo sola.
    const newPrice = (Number(variant.price) + 100).toFixed(2);
    let waiting = cajas.length;
    let release: (price: string) => void = () => undefined;
    const priceChanged = new Promise<string>((r) => (release = r));
    const onReady = async () => {
      if (--waiting === 0) {
        await prisma.productVariant.update({
          where: { id: variant.id },
          data: { price: newPrice },
        });
        log(
          `Precio cambiado en el servidor: ${variant.price.toFixed(2)} → ${newPrice}`,
        );
        release(newPrice);
      }
      return priceChanged;
    };

    log('Dos cajas Electron: se emparejan, se enrolan por syncPull y venden…');
    const started = Date.now();
    const results = await Promise.all(
      cajas.map((c) => runCaja(c.name, c.setup, c.code, c.dir, onReady)),
    );
    log(`Cajas terminadas en ${((Date.now() - started) / 1000).toFixed(1)} s`);

    // Servidor: cada terminal tiene todas sus ventas, sin huecos de local_seq.
    const checks = results.flat();
    const expectedSales = SALES * 2 + 2;
    for (const c of cajas) {
      const sales = await prisma.sale.findMany({
        where: { terminalId: c.setup.terminalId },
        select: {
          localSeq: true,
          taxTotal: true,
          lines: {
            select: {
              variantId: true,
              quantity: true,
              unitPrice: true,
              taxTotal: true,
              taxes: {
                select: {
                  taxId: true,
                  rate: true,
                  amountPerUnit: true,
                  base: true,
                  taxableUnits: true,
                  amount: true,
                  kind: true,
                  dianTaxCode: true,
                },
              },
            },
            orderBy: { lineNumber: 'asc' },
          },
        },
        orderBy: { localSeq: 'asc' },
      });
      const prices = [
        ...new Set(
          sales.flatMap((s) =>
            s.lines
              .filter((l) => l.variantId === variant.id)
              .map((l) => l.unitPrice.toFixed(2)),
          ),
        ),
      ];
      const seqs = sales.map((s) => Number(s.localSeq));
      const contiguous = seqs.every((s, i) => i === 0 || s === seqs[i - 1] + 1);
      checks.push({
        name: `${c.name}: el servidor tiene sus ${expectedSales} ventas`,
        ok: sales.length === expectedSales && contiguous,
        detail: `${sales.length} ventas, local_seq ${seqs[0]}…${seqs.at(-1)}`,
      });
      checks.push({
        name: `${c.name}: vendió al precio viejo y luego al nuevo`,
        ok: prices.length === 2 && prices.includes(newPrice),
        detail: prices.join(', '),
      });
      // La venta con impuestos llega con la copia de las tarifas aplicadas.
      const taxedSale = sales.find((s) =>
        s.lines.some((l) => l.variantId === POC_TAX_IDS.gaseosaVariantId),
      );
      const taxLines = (taxedSale?.lines ?? []).flatMap((l) =>
        l.taxes.map((t) => ({
          taxId: t.taxId,
          rate: t.rate?.toFixed(4) ?? null,
          amountPerUnit: t.amountPerUnit?.toFixed(4) ?? null,
          base: t.base.toFixed(2),
          taxableUnits: t.taxableUnits?.toFixed(4) ?? null,
          amount: t.amount.toFixed(2),
          kind: t.kind,
          dianTaxCode: t.dianTaxCode,
        })),
      );
      const expectedTaxes = [
        {
          taxId: POC_TAX_IDS.ivaTaxId,
          rate: '19.0000',
          amountPerUnit: null,
          base: '2000.00',
          taxableUnits: null,
          amount: '380.00',
          kind: 'VAT',
          dianTaxCode: '01',
        },
        {
          taxId: POC_TAX_IDS.bolsaTaxId,
          rate: null,
          amountPerUnit: '73.0000',
          base: '2.00',
          taxableUnits: '2.0000',
          amount: '146.00',
          kind: 'CONSUMPTION',
          dianTaxCode: '22',
        },
      ];
      checks.push({
        name: `${c.name}: el servidor guardó el impuesto de la venta y cada SaleLineTax con su código DIAN`,
        ok:
          taxedSale?.taxTotal.toFixed(2) === '526.00' &&
          JSON.stringify(taxLines) === JSON.stringify(expectedTaxes),
        detail: `taxTotal ${taxedSale?.taxTotal.toFixed(2)}; ${taxLines
          .map((t) => `${t.dianTaxCode} ${t.amount}`)
          .join(' + ')}`,
      });
      // La venta escaneada llega con las cantidades que resolvió la caja.
      const scannedSale = sales.find((s) =>
        s.lines.some((l) => l.variantId === POC_BARCODE_IDS.tomateVariantId),
      );
      const scannedLines = (scannedSale?.lines ?? [])
        .map(
          (l) =>
            `${l.variantId === variant.id ? 'agua' : 'tomate'} ${l.quantity.toFixed(4)}`,
        )
        .join(', ');
      checks.push({
        name: `${c.name}: el servidor recibió las cantidades escaneadas (1, paca x6, 1,25 kg)`,
        ok: scannedLines === 'agua 1.0000, agua 6.0000, tomate 1.2500',
        detail: scannedLines,
      });
    }

    console.log('\nResultado:');
    for (const c of checks)
      console.log(
        `  ${c.ok ? 'OK   ' : 'FALLA'} ${c.name}${c.detail ? ` — ${c.detail}` : ''}`,
      );
    const ok = checks.every((c) => c.ok);
    console.log(
      `\n${ok ? 'PRUEBA SUPERADA' : 'PRUEBA FALLIDA'} (bases locales en ${dir})`,
    );
    exitCode = ok ? 0 : 1;
  } finally {
    await tenantPrisma.onModuleDestroy();
    backend.kill();
  }
  process.exitCode = exitCode;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
