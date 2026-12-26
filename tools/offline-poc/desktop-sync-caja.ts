// Una caja de escritorio dentro de Electron, con el arranque real del sync
// (apps/app-pos-desktop/src/sync/desktop-sync.ts). La lanza desktop-sync.ts;
// no se usa sola.
//
// Recorrido: sin emparejar mide el reloj → vende → informa «not-paired» →
// rechaza un código falso → se empareja con el de pair-device → sincroniza en segundo
// plano → se reinicia con ventas pendientes y las envía sola al arrancar.
//
// Entrada por variables: CAJA_DIR, CAJA_SETUP (JSON de CajaSetup sin llave),
// PAIRING_CODE, POS_BACKEND_URL, SALES. El código no se imprime.
// Salida: una línea `RESULT {…}` con las comprobaciones.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, safeStorage } from 'electron';
import type { SyncStatus } from '@mt-pos/pos-sync';
import { getOrCreateDatabaseKey } from '../../apps/app-pos-desktop/src/local-db/database-key';
import {
  type DesktopSync,
  startDesktopSync,
} from '../../apps/app-pos-desktop/src/sync/desktop-sync';
import { Caja, type CajaSetup } from './caja';

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

const env = process.env;
const DIR = env['CAJA_DIR'] as string;
const SALES = Number(env['SALES'] ?? 5);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(
  sync: DesktopSync,
  done: (s: SyncStatus) => boolean,
  timeoutMs = 60_000,
): Promise<SyncStatus> {
  const until = Date.now() + timeoutMs;
  let last = await sync.service.status();
  while (!done(last) && Date.now() < until) {
    await sleep(250);
    last = await sync.service.status();
  }
  return last;
}

/** Vende con una conexión propia mientras el sync está apagado. */
async function sell(setup: CajaSetup, count: number, enroll: boolean) {
  const keyHex = await getOrCreateDatabaseKey({
    keyFile: join(DIR, 'caja.key'),
    databaseFile: join(DIR, 'caja.db'),
    storage: safeStorage,
  });
  const caja = new Caja(
    { ...setup, keyHex, dbPath: join(DIR, 'caja.db') },
    Math.random,
  );
  try {
    if (enroll) await caja.enroll();
    for (let i = 0; i < count; i++) await caja.sell(1 + (i % 3));
  } finally {
    caja.close();
  }
}

async function run(): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail = '') =>
    checks.push({ name, ok, detail });
  const setup = JSON.parse(env['CAJA_SETUP'] as string) as CajaSetup;
  const start = (withUrl = true) =>
    startDesktopSync({
      dataDir: DIR,
      migrationsDir: setup.migrationsDir,
      storage: safeStorage,
      isPackaged: false,
      env: withUrl ? { POS_BACKEND_URL: env['POS_BACKEND_URL'] } : {},
      appVersion: 'desktop-sync-poc',
    });

  // 1. Sin servidor configurado la caja no sincroniza, pero arranca.
  let sync = await start(false);
  const unconfigured = await sync.service.status();
  add(
    'Sin dirección del servidor: «not-configured»',
    unconfigured.problem === 'not-configured',
    JSON.stringify(unconfigured.problem),
  );
  sync.stop();

  // 2. Enrolada y sin emparejar: el latido mide el reloj (la venta lo exige).
  await sell(setup, 0, true);
  sync = await start();
  let status = await waitFor(sync, (s) => s.online);
  add(
    'Sin emparejar: mide el reloj y pide emparejar',
    status.online && status.problem === 'not-paired' && !status.paired,
    `en línea ${status.online}, problema ${status.problem}`,
  );
  sync.stop();

  // 3. Vende antes de emparejarse (regla 1): todo queda en el outbox.
  await sell(setup, SALES, false);
  sync = await start();
  status = await waitFor(sync, (s) => s.problem !== null);
  add(
    'Las ventas sin emparejar esperan en el outbox',
    status.problem === 'not-paired' && status.pending > 0,
    `pendientes ${status.pending}`,
  );

  // 4. Un código falso no empareja; el real sí.
  const wrong = await sync.service.pair('ZZZZ-ZZZZ');
  add(
    'Código falso: INVALID_CODE',
    !wrong.ok && wrong.failure === 'INVALID_CODE',
    JSON.stringify(wrong),
  );
  const paired = await sync.service.pair(env['PAIRING_CODE']);
  add(
    'Emparejada con el código de pair-device',
    paired.ok && paired.terminalId === setup.terminalId,
    paired.ok ? `terminal ${paired.terminalId}` : paired.failure,
  );
  add(
    'La credencial queda en disco cifrada por safeStorage',
    existsSync(join(DIR, 'device.cred')) &&
      !readFileSync(join(DIR, 'device.cred'))
        .toString('latin1')
        .includes('deviceSecret'),
  );

  // 5. El ciclo en segundo plano envía todo, sin que nadie lo pida.
  status = await waitFor(sync, (s) => s.pending === 0 && s.problem === null);
  add(
    'Sincronizó sola tras emparejarse',
    status.pending === 0 &&
      status.problem === null &&
      status.lastSyncAt !== null,
    `pendientes ${status.pending}, última ${status.lastSyncAt}`,
  );
  sync.stop();

  // 6. Se apaga, vende de nuevo y al volver a abrir envía sin pedir código.
  await sell(setup, SALES, false);
  sync = await start();
  status = await waitFor(sync, (s) => s.pending === 0 && s.problem === null);
  add(
    'Tras reiniciar sigue emparejada y envía lo pendiente',
    status.paired && status.pending === 0 && status.problem === null,
    `pendientes ${status.pending}, problema ${status.problem}`,
  );
  sync.stop();
  return checks;
}

void app.whenReady().then(async () => {
  let checks: Check[] = [];
  try {
    checks = await run();
  } catch (error) {
    checks.push({
      name: 'Sin errores inesperados',
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    });
  }
  console.log(`RESULT ${JSON.stringify(checks)}`);
  app.exit(checks.every((c) => c.ok) ? 0 : 1);
});
