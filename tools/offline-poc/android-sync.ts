// Una caja Android en el emulador contra el backend real: APK de depuración
// (Capacitor), base SQLCipher del plugin, credencial en el Keystore, HTTP
// nativo y el arranque de libs/pos/mobile-runtime. La caja empieza vacía, se
// empareja, se enrola por syncPull, vende en modo avión, se reinicia sin red
// y, al volver la red, envía todo. Cierra la salvedad «Android no se probó»
// de docs/pruebas-de-concepto/offline.md.
//
// La prueba maneja la caja por el depurador remoto del WebView (DevTools
// sobre adb), con los ganchos del build `mobile-development`
// (apps/app-pos/src/platform/e2e-hooks.ts). El código de emparejamiento no
// se imprime.
//
// Uso (desde la raíz, con .env configurado y el SDK de Android instalado):
//   npx nx build app-backend
//   npx nx run app-pos-mobile:apk
//   npx tsx --tsconfig tsconfig.base.json tools/offline-poc/android-sync.ts
// Con un emulador o teléfono conectado lo usa; si no, arranca el AVD
// `mtpos-api37` (AVD para elegir otro). El APK de depuración habla con
// localhost:3000; `adb reverse` lo lleva al backend de la prueba en PORT.
// Sin red = modo avión y sin `adb reverse` (que va por adb, no por la red).
// Variables opcionales: SALES (5), AVD, PORT (3402).
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  EnvSingleTenantResolver,
  POC_TENANT_ID,
  TenantPrismaService,
  issuePairingCodeFromEnv,
} from '@mt-pos/backend-tenancy';
import type { SyncStatus } from '@mt-pos/pos-sync';
import { newId } from '@mt-pos/shared-domain';
import type { ClsService } from 'nestjs-cls';
import { createControlPlanePrisma } from '../../libs/backend/tenancy/src/lib/control-plane-prisma';
import { registerLocalTenant } from '../../libs/backend/tenancy/src/testing/local-tenant';
import {
  POC_IDS,
  createTerminal,
  seedCashier,
  seedReferenceData,
} from '../../libs/backend/feature-sync/src/testing/poc-fixtures';
import { checkStockBalance, stockGaps, type Check } from './verify';

const ROOT = join(import.meta.dirname, '../..');
if (existsSync(join(ROOT, '.env'))) process.loadEnvFile(join(ROOT, '.env'));

const SALES = Number(process.env['SALES'] ?? 5);
const AVD = process.env['AVD'] ?? 'mtpos-api37';
const PORT = Number(process.env['PORT'] ?? 3402);
// El build mobile-development habla con http://localhost:3000/api/graphql.
const DEVICE_PORT = 3000;
const GRAPHQL_URL = `http://localhost:${PORT}/api/graphql`;
const TENANT_SLUG = 'offline-poc';
const OPERATOR = 'soporte@offline-poc.local';
const APP_ID = 'co.mtpos.pos';
const APK = join(
  ROOT,
  'apps/app-pos-mobile/android/app/build/outputs/apk/debug/app-debug.apk',
);
const DEVTOOLS_PORT = 9333;
const SDK =
  process.env['ANDROID_HOME'] ??
  join(process.env['LOCALAPPDATA'] ?? '', 'Android/Sdk');
const ADB = join(SDK, 'platform-tools/adb');
const EMULATOR = join(SDK, 'emulator/emulator');

const log = (msg: string) =>
  console.log(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Ninguna llamada a adb espera para siempre.
const ADB_TIMEOUT_MS = 120_000;

function adb(...args: string[]): string {
  const result = spawnSync(ADB, args, {
    encoding: 'utf8',
    timeout: ADB_TIMEOUT_MS,
  });
  if (result.status !== 0) {
    throw new Error(`adb ${args[0]} falló: ${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

const tryAdb = (...args: string[]) =>
  spawnSync(ADB, args, { encoding: 'utf8', timeout: ADB_TIMEOUT_MS });

function connectedDevice(): boolean {
  return adb('devices')
    .split(/\r?\n/)
    .slice(1)
    .some((line) => /\tdevice$/.test(line));
}

/** Usa el dispositivo conectado o arranca el AVD; devuelve el emulador si lo arrancó. */
async function ensureDevice(): Promise<ChildProcess | null> {
  if (connectedDevice()) return null;
  log(`Arrancando el emulador ${AVD}…`);
  const emulator = spawn(
    EMULATOR,
    // Sin ventana: en un equipo de 8 GB la memoria no alcanza para más.
    ['-avd', AVD, '-no-snapshot', '-no-boot-anim', '-no-audio', '-no-window'],
    { stdio: 'ignore', detached: false },
  );
  // Sondeo con límite (no `adb wait-for-device`, que bloquea sin tiempo
  // máximo). El primer arranque de un AVD nuevo tarda varios minutos.
  for (let i = 0; i < 600; i++) {
    const booted = spawnSync(ADB, ['shell', 'getprop', 'sys.boot_completed'], {
      encoding: 'utf8',
      timeout: 10_000,
    });
    if (booted.stdout?.trim() === '1') return emulator;
    await sleep(1_000);
  }
  emulator.kill();
  throw new Error('El emulador no terminó de arrancar');
}

/**
 * Con red: modo avión apagado y el puerto del teléfono llevado al backend.
 * Sin red: modo avión y sin `adb reverse`, que no pasa por la red del teléfono.
 */
function setOnline(online: boolean): void {
  setAirplane(!online);
  if (online) adb('reverse', `tcp:${DEVICE_PORT}`, `tcp:${PORT}`);
  else tryAdb('reverse', '--remove', `tcp:${DEVICE_PORT}`);
}

function setAirplane(on: boolean): void {
  adb(
    'shell',
    'cmd',
    'connectivity',
    'airplane-mode',
    on ? 'enable' : 'disable',
  );
}

async function startBackend(): Promise<ChildProcess> {
  const main = join(ROOT, 'dist/apps/app-backend/main.js');
  if (!existsSync(main))
    throw new Error('Falta el build del backend: npx nx build app-backend');
  const busy = await fetch(GRAPHQL_URL, { method: 'POST' }).then(
    () => true,
    () => false,
  );
  if (busy)
    throw new Error(`El puerto ${PORT} está ocupado (PORT para usar otro)`);
  const child = spawn(process.execPath, [main], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  // Solo el final del error, si no arranca, sin cadenas de conexión (regla 13).
  let stderr = '';
  child.stderr?.on('data', (d: Buffer) => {
    stderr = (stderr + d.toString())
      .replace(/postgres(ql)?:\/\/\S+/gi, 'postgres://[oculto]')
      .slice(-2_000);
  });
  for (let i = 0; i < 180; i++) {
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
    await sleep(500);
  }
  child.kill();
  throw new Error(`El backend no arrancó en 90 s. ${stderr}`);
}

/** Sesión de DevTools con el WebView de la caja. */
class WebViewSession {
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();

  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data)) as {
        id?: number;
        result?: unknown;
        error?: { message: string };
      };
      if (msg.id === undefined) return;
      const waiter = this.pending.get(msg.id);
      if (!waiter) return;
      this.pending.delete(msg.id);
      if (msg.error) waiter.reject(new Error(msg.error.message));
      else waiter.resolve(msg.result);
    });
  }

  /** Lanza la app y se conecta a su WebView. */
  static async launch(): Promise<WebViewSession> {
    // En un emulador con poca memoria Android puede matar la app al arrancar
    // («failed to attach … start timeout»): se reintenta desde cero.
    let pid = '';
    for (let attempt = 1; attempt <= 3 && !pid; attempt++) {
      if (attempt > 1) {
        tryAdb('shell', 'am', 'force-stop', APP_ID);
        await sleep(5_000);
      }
      tryAdb('shell', 'am', 'start', '-W', '-n', `${APP_ID}/.MainActivity`);
      for (let i = 0; i < 60 && !pid; i++) {
        pid = tryAdb('shell', 'pidof', APP_ID).stdout.trim();
        if (!pid) await sleep(500);
      }
    }
    if (!pid) throw new Error('La app no arrancó tras 3 intentos');
    tryAdb('forward', '--remove', `tcp:${DEVTOOLS_PORT}`);
    adb(
      'forward',
      `tcp:${DEVTOOLS_PORT}`,
      `localabstract:webview_devtools_remote_${pid}`,
    );
    for (let i = 0; i < 60; i++) {
      try {
        // Con tiempo máximo: antes de que el WebView abra su socket, la
        // conexión por `adb forward` puede quedar colgada.
        const res = await fetch(`http://127.0.0.1:${DEVTOOLS_PORT}/json/list`, {
          signal: AbortSignal.timeout(3_000),
        });
        const pages = (await res.json()) as {
          type: string;
          webSocketDebuggerUrl?: string;
        }[];
        const page = pages.find(
          (p) => p.type === 'page' && p.webSocketDebuggerUrl,
        );
        if (page?.webSocketDebuggerUrl) {
          const socket = new WebSocket(page.webSocketDebuggerUrl);
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
              socket.close();
              reject(new Error('DevTools no abrió en 10 s'));
            }, 10_000);
            socket.addEventListener(
              'open',
              () => {
                clearTimeout(timer);
                resolve();
              },
              { once: true },
            );
            socket.addEventListener(
              'error',
              () => {
                clearTimeout(timer);
                reject(new Error('DevTools no conectó'));
              },
              { once: true },
            );
          });
          const session = new WebViewSession(socket);
          await session.waitFor(
            'typeof window.mtPosSync === "object" && typeof window.__mtPosE2e === "object"',
            180_000,
          );
          // La primera vez abre la base y aplica las migraciones; en un
          // emulador recién encendido el WebView tarda en arrancar.
          await session.eval(
            'window.mtPosSync.status().then(() => true)',
            300_000,
          );
          return session;
        }
      } catch {
        // el WebView todavía no publica su depurador
      }
      await sleep(500);
    }
    throw new Error('No se pudo conectar con el WebView de la caja');
  }

  /** Cada orden con tiempo máximo: una venta o un ciclo de sync caben holgados. */
  private send(
    method: string,
    params: unknown,
    timeoutMs = 120_000,
  ): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(`DevTools no respondió ${method} en ${timeoutMs / 1000} s`),
        );
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  /** Evalúa una expresión (puede ser una promesa) y devuelve su valor. */
  async eval<T>(expression: string, timeoutMs?: number): Promise<T> {
    const result = (await this.send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      timeoutMs,
    )) as {
      result: { value?: unknown };
      exceptionDetails?: { exception?: { description?: string }; text: string };
    };
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.exception?.description ??
          result.exceptionDetails.text,
      );
    }
    return result.result.value as T;
  }

  async waitFor(expression: string, timeoutMs = 30_000): Promise<void> {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if (await this.eval<boolean>(`Boolean(${expression})`).catch(() => false))
        return;
      await sleep(250);
    }
    throw new Error(`Tiempo agotado esperando: ${expression}`);
  }

  status(): Promise<SyncStatus> {
    return this.eval<SyncStatus>('window.mtPosSync.status()');
  }

  async waitStatus(
    done: (s: SyncStatus) => boolean,
    timeoutMs = 90_000,
  ): Promise<SyncStatus> {
    const until = Date.now() + timeoutMs;
    let last = await this.status();
    while (!done(last) && Date.now() < until) {
      await this.eval('window.__mtPosE2e.syncNow()').catch(() => undefined);
      await sleep(1_000);
      last = await this.status();
    }
    return last;
  }

  query<T>(sql: string, params: (string | number | null)[] = []): Promise<T[]> {
    return this.eval<T[]>(
      `window.__mtPosE2e.query(${JSON.stringify(sql)}, ${JSON.stringify(params)})`,
    );
  }

  close(): void {
    this.socket.close();
  }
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
  if (!existsSync(APK))
    throw new Error(
      'Falta el APK de depuración: npx nx run app-pos-mobile:apk',
    );
  await registerLocalTenant(process.env, {
    slug: TENANT_SLUG,
    databaseUrl: process.env['TENANT_DATABASE_URL'] as string,
    operatorEmail: OPERATOR,
  });
  const runId = new Date().toISOString().replace(/[:.]/g, '-');

  const emulator = await ensureDevice();
  const backend = await startBackend();
  log(
    `Backend en ${GRAPHQL_URL} (localhost:${DEVICE_PORT} en el teléfono, por adb reverse)`,
  );
  const cls = { get: () => POC_TENANT_ID } as unknown as ClsService;
  const tenantPrisma = new TenantPrismaService(
    cls,
    new EnvSingleTenantResolver(process.env),
  );
  const controlPlane = createControlPlanePrisma(process.env);
  let session: WebViewSession | null = null;
  let exitCode = 1;
  // Fuera del try: si algo falla a mitad, igual se imprime lo comprobado.
  const checks: Check[] = [];
  try {
    setOnline(true);
    const prisma = await tenantPrisma.clientFor(POC_TENANT_ID);
    await seedReferenceData(prisma);
    await seedCashier(prisma);
    const stockBaseline = await stockGaps(prisma);
    const terminal = await createTerminal(prisma, `Caja Android (${runId})`);
    const { code } = await issuePairingCodeFromEnv(process.env, {
      tenant: TENANT_SLUG,
      terminalId: terminal.terminalId,
      operatorEmail: OPERATOR,
      replace: false,
    });

    // Instalación limpia: sin base, sin frase de paso y sin credencial.
    tryAdb('uninstall', APP_ID);
    adb('install', '-r', APK);
    log('APK instalado; abriendo la caja…');
    session = await WebViewSession.launch();
    const push = (name: string, ok: boolean, detail: string) =>
      checks.push({ name, ok, detail });

    const fresh = await session.status();
    push(
      'recién instalada no está emparejada',
      !fresh.paired && !fresh.enrolled,
      `problema ${fresh.problem}`,
    );

    const paired = await session.eval<{ ok: boolean; terminalId?: string }>(
      `window.mtPosSync.pair(${JSON.stringify(code)})`,
    );
    push(
      'se empareja con el código de pair-device',
      paired.ok && paired.terminalId === terminal.terminalId,
      paired.ok ? 'ok' : JSON.stringify(paired),
    );
    const enrolled = await session.waitStatus((s) => s.ready && s.online);
    push(
      'se enrola por syncPull y termina la primera descarga',
      enrolled.enrolled &&
        enrolled.ready &&
        enrolled.terminalId === terminal.terminalId,
      `problema ${enrolled.problem}`,
    );
    const registration = await controlPlane.deviceRegistration.findUnique({
      where: { id: terminal.terminalId },
      select: { platform: true },
    });
    push(
      'el servidor la registró como android',
      registration?.platform === 'android',
      registration?.platform ?? 'sin registro',
    );

    // La base del plugin está cifrada: no empieza con el encabezado de SQLite.
    const header = tryAdb(
      'shell',
      'run-as',
      APP_ID,
      'head',
      '-c',
      '16',
      'databases/cajaSQLite.db',
    );
    push(
      'la base local está cifrada (SQLCipher)',
      header.status === 0 &&
        header.stdout.length > 0 &&
        !header.stdout.startsWith('SQLite format 3'),
      header.status === 0 ? 'sin encabezado de SQLite' : header.stderr.trim(),
    );

    // La caja ya maneja turnos (el servidor los anuncia): sin uno no vende.
    // Se abre y se envía con red; ocupa el local_seq 1.
    await session.eval(
      `window.__mtPosE2e.openShift(${JSON.stringify(POC_IDS.cashierId)})`,
    );
    await session.eval('window.__mtPosE2e.syncNow()');
    await session.waitStatus((s) => s.pending === 0, 45_000);

    // Rollback en el plugin real: consecutivo y outbox vuelven a como estaban.
    const snapshot = () =>
      session!.query<{ next_number: number; events: number }>(
        `SELECT (SELECT SUM(next_number) FROM numbering_cursor) AS next_number,
                (SELECT COUNT(*) FROM outbox) AS events`,
      );
    const [before] = await snapshot();
    const failure = await session.eval<string>(
      'window.__mtPosE2e.failAfterNumbering()',
    );
    const [after] = await snapshot();
    push(
      'una venta que falla tras tomar el consecutivo no deja número ni evento',
      failure === 'falla provocada por la prueba' &&
        JSON.stringify(before) === JSON.stringify(after),
      `${failure}; antes ${JSON.stringify(before)}, después ${JSON.stringify(after)}`,
    );

    // COMMIT rechazado en el plugin real (llave foránea diferida, como un
    // disco lleno al confirmar): SQLite deja la transacción abierta y Android
    // cree que se cerró. La caja reabre la conexión y sigue sin reiniciar; la
    // lectura siguiente ya es una transacción nueva.
    const commitFailure = await session.eval<string>(
      'window.__mtPosE2e.failAtCommit()',
    );
    const [afterCommit] = await snapshot().catch(() => [undefined]);
    push(
      'un COMMIT rechazado no deja número ni evento, y la caja sigue operando sin reiniciar',
      /FOREIGN KEY/i.test(commitFailure) &&
        JSON.stringify(before) === JSON.stringify(afterCommit),
      `${commitFailure}; antes ${JSON.stringify(before)}, después ${JSON.stringify(afterCommit)}`,
    );

    log(`Modo avión; vendiendo ${SALES} veces sin red…`);
    setOnline(false);
    await sleep(3_000);
    const sold: string[] = [];
    let saleError = '';
    // La última venta usa un saleId conocido: tras reiniciar se reintenta,
    // como si la pantalla hubiera perdido la respuesta.
    const retriedSale = {
      saleId: newId(),
      cashierId: POC_IDS.cashierId,
      variantId: POC_IDS.variantId,
      paymentMethodId: POC_IDS.paymentMethodId,
      quantity: '1',
    };
    for (let i = 0; i < SALES; i++) {
      try {
        const sale = await session.eval<{ documentNumber: string }>(
          `window.__mtPosE2e.sell(${JSON.stringify(
            i === SALES - 1
              ? retriedSale
              : {
                  cashierId: POC_IDS.cashierId,
                  variantId: POC_IDS.variantId,
                  paymentMethodId: POC_IDS.paymentMethodId,
                  quantity: String(1 + (i % 3)),
                },
          )})`,
        );
        sold.push(sale.documentNumber);
      } catch (error) {
        saleError = error instanceof Error ? error.message : String(error);
        break;
      }
    }
    push(
      `vende ${SALES} veces en modo avión`,
      sold.length === SALES,
      saleError || sold.join(', '),
    );
    const offline = await session.waitStatus((s) => !s.online, 45_000);
    push(
      'sin red los eventos esperan en el outbox',
      !offline.online && offline.pending === SALES,
      `pendientes ${offline.pending}, problema ${offline.problem}`,
    );

    log('Reiniciando la app sin red…');
    session.close();
    adb('shell', 'am', 'force-stop', APP_ID);
    session = await WebViewSession.launch();
    const restarted = await session.status();
    push(
      'tras reiniciar sin red conserva las ventas pendientes',
      restarted.paired && restarted.enrolled && restarted.pending === SALES,
      `pendientes ${restarted.pending}`,
    );

    // Ventas idempotentes: la pantalla, al arrancar, encuentra el cobro que
    // quedó en el aire, y un reintento con el mismo saleId no vende otra vez.
    const [beforeRetry] = await snapshot();
    const found = await session.eval<{ documentNumber: string } | null>(
      `window.__mtPosE2e.findSale(${JSON.stringify(retriedSale.saleId)})`,
    );
    const retried = await session.eval<{
      documentNumber: string;
      replayed: boolean;
    }>(`window.__mtPosE2e.sell(${JSON.stringify(retriedSale)})`);
    const [afterRetry] = await snapshot();
    push(
      'un reintento con el mismo saleId devuelve la venta sin otro consecutivo',
      found?.documentNumber === sold[SALES - 1] &&
        retried.replayed &&
        retried.documentNumber === sold[SALES - 1] &&
        afterRetry?.events === SALES + 1 &&
        afterRetry.next_number === beforeRetry?.next_number,
      `encontrada ${found?.documentNumber ?? 'no'}, reintento ${retried.documentNumber} (replayed ${retried.replayed}), eventos ${afterRetry?.events}`,
    );

    log('Vuelve la red; esperando el envío…');
    setOnline(true);
    const drained = await session.waitStatus(
      (s) => s.pending === 0 && s.online,
      120_000,
    );
    push(
      'al volver la red envía todo',
      drained.pending === 0 && drained.needsReview === 0,
      `pendientes ${drained.pending}, en revisión ${drained.needsReview}`,
    );

    // Local: outbox confirmado y local_seq 1..N.
    const outbox = await session.query<{ local_seq: number; status: string }>(
      'SELECT local_seq, status FROM outbox ORDER BY local_seq',
    );
    push(
      `outbox local: el turno y ${SALES} ventas APPLIED con local_seq 1..${SALES + 1}`,
      outbox.length === SALES + 1 &&
        outbox.every((e, i) => e.local_seq === i + 1 && e.status === 'APPLIED'),
      outbox.map((e) => `${e.local_seq}:${e.status}`).join(' '),
    );

    // Servidor: las mismas ventas, con el número que imprimió la caja.
    const local = await session.query<{
      id: string;
      document_prefix: string;
      document_number: number;
      total: string;
    }>(
      'SELECT id, document_prefix, document_number, total FROM sale ORDER BY document_number',
    );
    const server = await prisma.sale.findMany({
      where: { terminalId: terminal.terminalId },
      select: {
        id: true,
        localSeq: true,
        total: true,
        fiscalDocuments: { select: { prefix: true, number: true } },
      },
      orderBy: { localSeq: 'asc' },
    });
    const byId = new Map(server.map((s) => [s.id, s]));
    const same =
      server.length === local.length &&
      local.every((l) => {
        const s = byId.get(l.id);
        const doc = s?.fiscalDocuments[0];
        return (
          s?.fiscalDocuments.length === 1 &&
          doc?.prefix === l.document_prefix &&
          doc.number === l.document_number &&
          s.total.toFixed(2) === Number(l.total).toFixed(2)
        );
      });
    push(
      `el servidor tiene las ${SALES} ventas con el número, prefijo y total de la caja`,
      same && server.length === SALES,
      `caja ${local.length}, servidor ${server.length}`,
    );
    const seqs = server.map((s) => Number(s.localSeq));
    const numbers = local.map((l) => l.document_number);
    push(
      'local_seq y consecutivos DIAN contiguos, sin repetir',
      seqs.every((s, i) => s === i + 2) &&
        numbers.every((n, i) => i === 0 || n === numbers[i - 1] + 1) &&
        new Set(numbers).size === numbers.length,
      `local_seq ${seqs[0]}…${seqs.at(-1)}, números ${numbers[0]}…${numbers.at(-1)}`,
    );
    checks.push(
      await checkStockBalance(prisma, stockBaseline, [terminal.terminalId]),
    );

    exitCode = checks.every((c) => c.ok) ? 0 : 1;
  } catch (error) {
    checks.push({
      name: 'la prueba llegó al final',
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    });
  } finally {
    console.log('\nResultado:');
    for (const c of checks)
      console.log(
        `  ${c.ok ? 'OK   ' : 'FALLA'} ${c.name}${c.detail ? ` — ${c.detail}` : ''}`,
      );
    const ok = exitCode === 0 && checks.every((c) => c.ok);
    console.log(`\n${ok ? 'PRUEBA SUPERADA' : 'PRUEBA FALLIDA'}`);
    session?.close();
    tryAdb('shell', 'cmd', 'connectivity', 'airplane-mode', 'disable');
    tryAdb('reverse', '--remove', `tcp:${DEVICE_PORT}`);
    tryAdb('forward', '--remove', `tcp:${DEVTOOLS_PORT}`);
    await controlPlane.$disconnect();
    await tenantPrisma.onModuleDestroy();
    backend.kill();
    if (emulator) {
      tryAdb('emu', 'kill');
      emulator.kill();
    }
  }
  process.exitCode = exitCode;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
