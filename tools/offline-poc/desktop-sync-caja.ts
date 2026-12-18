// Una caja de escritorio dentro de Electron, con el arranque real del sync
// (apps/app-pos-desktop/src/sync/desktop-sync.ts). La lanza desktop-sync.ts;
// no se usa sola.
//
// Recorrido: sin emparejar mide el reloj y no vende → rechaza un código falso
// → se empareja con el de pair-device → se enrola por syncPull → vende y
// envía al reiniciar → vende gaseosa con IVA y bolsas con los impuestos
// recibidos → vende escaneando un EAN-13, su paca y una etiqueta de báscula
// → entra con el PIN del cajero recibido por syncPull → recibe un cambio de precio del servidor en segundo plano y
// vende con él → con el comercio suspendido vende, avisa y no envía; al
// reactivarlo envía → (solo con REVOKE=1) revocada pide emparejar, sigue
// vendiendo y guarda su credencial como respaldo; si el servidor la vuelve a
// aceptar (backend corregido) vuelve sola; revocada otra vez, una copia vieja
// de su base no puede rehabilitarla; emparejada de nuevo con su base al día,
// envía lo pendiente y descarta el respaldo → (solo con RESTORE=1)
// restaurada sobre su carpeta una copia vieja de su base, con la credencial
// vigente, el sync la detecta y la caja deja de vender.
//
// Entrada por variables: CAJA_DIR, CAJA_SETUP (JSON de CajaSetup sin llave),
// PAIRING_CODE, POS_BACKEND_URL, SALES, REVOKE. El código no se imprime.
// Salida: una línea `RESULT {…}` con las comprobaciones.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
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

/** Abre la base de la caja con una conexión propia (como la venta). */
async function openCaja(setup: CajaSetup): Promise<Caja> {
  const keyHex = await getOrCreateDatabaseKey({
    keyFile: join(DIR, 'caja.key'),
    databaseFile: join(DIR, 'caja.db'),
    storage: safeStorage,
  });
  return new Caja(
    { ...setup, keyHex, dbPath: join(DIR, 'caja.db') },
    Math.random,
  );
}

/** Vende `count` veces; devuelve el error de la primera que falle. */
async function sell(setup: CajaSetup, count: number): Promise<string | null> {
  const caja = await openCaja(setup);
  try {
    for (let i = 0; i < count; i++) await caja.sell(1 + (i % 3));
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    caja.close();
  }
}

/** Vende con impuestos y devuelve lo que la caja guardó de esa venta. */
async function sellTaxed(
  setup: CajaSetup,
): Promise<{ error: string | null; taxTotal?: string; taxes?: string }> {
  const caja = await openCaja(setup);
  try {
    await caja.sellTaxed();
    const [sale] = await caja.query<{ id: string; tax_total: string }>(
      'SELECT id, tax_total FROM sale ORDER BY occurred_at DESC, id DESC LIMIT 1',
    );
    const taxes = await caja.query<{ tax_code: string; amount: string }>(
      `SELECT t.tax_code, t.amount FROM sale_line_tax t
         JOIN sale_line l ON l.id = t.sale_line_id
        WHERE l.sale_id = ? ORDER BY l.line_number`,
      [sale?.id ?? ''],
    );
    return {
      error: null,
      taxTotal: sale?.tax_total,
      taxes: taxes.map((t) => `${t.tax_code} ${t.amount}`).join(', '),
    };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  } finally {
    caja.close();
  }
}

/** Vende escaneando y devuelve las cantidades que la caja guardó. */
async function sellScanned(
  setup: CajaSetup,
): Promise<{ error: string | null; quantities?: string }> {
  const caja = await openCaja(setup);
  try {
    await caja.sellScanned();
    const lines = await caja.query<{ quantity: string }>(
      `SELECT l.quantity FROM sale_line l
        WHERE l.sale_id = (SELECT id FROM sale ORDER BY occurred_at DESC, id DESC LIMIT 1)
        ORDER BY l.line_number`,
    );
    return { error: null, quantities: lines.map((l) => l.quantity).join(', ') };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  } finally {
    caja.close();
  }
}

/**
 * Entra con el PIN del cajero y, al final, prueba el bloqueo: 5 PIN errados
 * bloquean; 5 minutos después vuelve a entrar.
 */
async function signInChecks(
  setup: CajaSetup,
): Promise<{ ok: string | null; wrong: string[]; afterLock: string | null }> {
  const caja = await openCaja(setup);
  try {
    const pin = setup.cashierPin as string;
    const ok = await caja.signIn(pin);
    const start = new Date();
    const wrong: string[] = [];
    for (let i = 0; i < 6; i++) {
      wrong.push((await caja.signIn('000001', start)) ?? 'ENTRÓ');
    }
    const afterLock = await caja.signIn(
      pin,
      new Date(start.getTime() + 5 * 60 * 1000 + 1000),
    );
    return { ok, wrong, afterLock };
  } finally {
    caja.close();
  }
}

async function localPrice(setup: CajaSetup): Promise<string | null> {
  const caja = await openCaja(setup);
  try {
    const [row] = await caja.query<{ price: string }>(
      'SELECT price FROM catalog_variant WHERE id = ?',
      [setup.variant.id],
    );
    return row?.price ?? null;
  } finally {
    caja.close();
  }
}

/**
 * Pide al orquestador que cambie el precio en el servidor y espera el nuevo.
 * El aviso va por un archivo en la carpeta de la caja: el proceso principal
 * de Electron en Windows no recibe stdin.
 */
async function askPriceChange(): Promise<string> {
  console.log('READY_FOR_PRICE');
  const file = join(DIR, 'price.txt');
  for (;;) {
    if (existsSync(file)) return readFileSync(file, 'utf8').trim();
    await sleep(100);
  }
}

/**
 * Pide al orquestador una acción en el servidor (suspender, revocar…) y
 * espera su respuesta, que deja en `<acción>.txt` en la carpeta de la caja.
 */
async function ask(action: string): Promise<string> {
  console.log(`ASK ${action}`);
  const file = join(DIR, `${action}.txt`);
  for (;;) {
    if (existsSync(file)) return readFileSync(file, 'utf8').trim();
    await sleep(100);
  }
}

/**
 * Reinicia el sync hasta que se cumpla `done`. Arrancar dispara un ciclo
 * enseguida: así la prueba no espera los 5 minutos de reintento tras un
 * rechazo. Devuelve el sync detenido y el último estado.
 */
async function restartUntil(
  start: () => Promise<DesktopSync>,
  done: (s: SyncStatus) => boolean,
  timeoutMs = 90_000,
): Promise<SyncStatus> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const sync = await start();
    const status = await waitFor(sync, done, 5_000);
    await sync.stop();
    if (done(status) || Date.now() >= until) return status;
  }
}

/**
 * Copia la base de la caja (con su llave y el WAL) a otra carpeta, sin la
 * credencial: es la «copia de seguridad» que un técnico restauraría. Solo con
 * el sync detenido.
 */
function snapshotDatabase(to: string): void {
  mkdirSync(to, { recursive: true });
  for (const file of ['caja.db', 'caja.db-wal', 'caja.db-shm', 'caja.key']) {
    if (existsSync(join(DIR, file)))
      copyFileSync(join(DIR, file), join(to, file));
  }
}

/**
 * Restaura sobre la carpeta de la caja una copia de su base (sin tocar la
 * credencial): lo que haría un técnico con un respaldo. Solo con el sync
 * detenido.
 */
function restoreDatabase(from: string): void {
  for (const file of ['caja.db', 'caja.db-wal', 'caja.db-shm', 'caja.key']) {
    rmSync(join(DIR, file), { force: true });
    if (existsSync(join(from, file)))
      copyFileSync(join(from, file), join(DIR, file));
  }
}

async function run(): Promise<Check[]> {
  const checks: Check[] = [];
  const begun = Date.now();
  // Traza por comprobación (la reenvía el orquestador): dónde se va el tiempo.
  const add = (name: string, ok: boolean, detail = '') => {
    console.log(`STEP ${((Date.now() - begun) / 1000).toFixed(1)} s ${name}`);
    checks.push({ name, ok, detail });
  };
  const setup = JSON.parse(env['CAJA_SETUP'] as string) as CajaSetup;
  const start = (withUrl = true) =>
    startDesktopSync({
      dataDir: DIR,
      migrationsDir: setup.migrationsDir,
      storage: safeStorage,
      isPackaged: false,
      env: withUrl ? { POS_BACKEND_URL: env['POS_BACKEND_URL'] } : {},
      appVersion: 'desktop-sync-poc',
      // Prueba la credencial rechazada cada 2 s en vez de cada 5 min.
      rejectedRetryMs: 2_000,
    });

  // 1. Sin servidor configurado la caja no sincroniza, pero arranca.
  let sync = await start(false);
  const unconfigured = await sync.service.status();
  add(
    'Sin dirección del servidor: «not-configured»',
    unconfigured.problem === 'not-configured',
    JSON.stringify(unconfigured.problem),
  );
  await sync.stop();

  // 2. Instalada y sin emparejar: mide el reloj, pero sin datos no vende.
  sync = await start();
  let status = await waitFor(sync, (s) => s.online);
  add(
    'Sin emparejar: mide el reloj, pide emparejar y no está enrolada',
    status.online &&
      status.problem === 'not-paired' &&
      !status.paired &&
      !status.enrolled,
    `en línea ${status.online}, problema ${status.problem}, enrolada ${status.enrolled}`,
  );
  await sync.stop();
  const refused = await sell(setup, 1);
  add(
    'Sin enrolar no vende (falta la configuración de la terminal)',
    refused !== null,
    refused ?? 'vendió',
  );

  // 3. Un código falso no empareja; el real sí.
  sync = await start();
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

  // 4. El primer pull la enrola: terminal, catálogo, medio de pago y rango.
  // Vende cuando termina la primera descarga completa (`ready`).
  status = await waitFor(sync, (s) => s.ready && s.problem === null);
  add(
    'Se enroló sola por syncPull y terminó la primera descarga',
    status.enrolled && status.ready && status.problem === null,
    `enrolada ${status.enrolled}, lista ${status.ready}, problema ${status.problem}`,
  );
  await sync.stop();
  // Copia de la base recién enrolada, antes de vender: luego quedará vieja.
  const staleDir = join(DIR, 'copia-vieja');
  if (env['REVOKE'] === '1' || env['RESTORE'] === '1') {
    snapshotDatabase(staleDir);
  }
  const firstPrice = await localPrice(setup);
  add(
    'Recibió el catálogo del servidor',
    firstPrice === setup.variant.price,
    `precio local ${firstPrice}`,
  );
  // El cajero llegó por syncPull con el hash de su PIN y su rol.
  const pins = await signInChecks(setup);
  add(
    'Entra con el PIN del cajero recibido por syncPull',
    pins.ok === null,
    pins.ok ?? '',
  );
  add(
    'Cinco PIN errados bloquean; cinco minutos después vuelve a entrar',
    pins.wrong.join(',') ===
      'WRONG_PIN,WRONG_PIN,WRONG_PIN,WRONG_PIN,LOCKED,LOCKED' &&
      pins.afterLock === null,
    `${pins.wrong.join(', ')}; después: ${pins.afterLock ?? 'entró'}`,
  );

  // 5. Vende y, al volver a abrir, envía sin pedir código.
  const soldError = await sell(setup, SALES);
  add('Vende con los datos recibidos', soldError === null, soldError ?? '');
  // Gaseosa $2.380 con IVA 19 % incluido → IVA 380; dos bolsas → INC 2 × 73.
  // La bolsa está asignada a la tarifa de 2025 ($70): la caja aplica la de su
  // serie vigente a la fecha de la venta.
  const taxed = await sellTaxed(setup);
  add(
    'Vende con IVA 19 % y bolsas: impuesto 526,00 copiado en la línea',
    taxed.error === null &&
      taxed.taxTotal === '526.00' &&
      taxed.taxes === 'IVA 380.00, INC_BOLSA 146.00',
    taxed.error ?? `impuesto ${taxed.taxTotal}; ${taxed.taxes}`,
  );
  // Agua por EAN-13 (1), su paca x6 (6) y tomate con etiqueta de báscula de
  // 1.250 g (1,25 kg), con los códigos y el formato recibidos por syncPull.
  const scanned = await sellScanned(setup);
  add(
    'Vende escaneando: EAN-13, paca x6 y etiqueta de báscula de 1,25 kg',
    scanned.error === null && scanned.quantities === '1, 6, 1.25',
    scanned.error ?? `cantidades ${scanned.quantities}`,
  );
  sync = await start();
  status = await waitFor(sync, (s) => s.pending === 0 && s.problem === null);
  add(
    'Tras reiniciar sigue emparejada y envía lo pendiente',
    status.paired && status.pending === 0 && status.problem === null,
    `pendientes ${status.pending}, problema ${status.problem}`,
  );

  // 6. Un cambio de precio en el servidor llega por syncPull en un ciclo.
  //    La base se lee solo con el sync detenido: better-sqlite3 es síncrono y
  //    una segunda conexión esperando el bloqueo congelaría el proceso.
  const newPrice = await askPriceChange();
  let price: string | null = null;
  for (let i = 0; i < 20 && price !== newPrice; i++) {
    await sleep(1_000);
    await sync.stop();
    price = await localPrice(setup);
    if (price !== newPrice) sync = await start();
  }
  add(
    'El cambio de precio del servidor llegó por syncPull',
    price === newPrice,
    `${setup.variant.price} → ${price}`,
  );

  const againError = await sell(setup, SALES);
  sync = await start();
  status = await waitFor(sync, (s) => s.pending === 0 && s.problem === null);
  add(
    'Vende con el precio nuevo y lo envía',
    againError === null && status.pending === 0,
    againError ?? `pendientes ${status.pending}`,
  );
  await sync.stop();

  // 7. Comercio suspendido: la caja vende, avisa y no envía; conserva la
  //    credencial. Al reactivarlo envía lo pendiente sin intervención.
  await ask('suspend');
  const suspendedSale = await sell(setup, 1);
  status = await restartUntil(start, (s) => s.problem === 'suspended');
  add(
    'Suspendido: vende, avisa «suspended» y la venta espera en el outbox',
    suspendedSale === null &&
      status.problem === 'suspended' &&
      status.paired &&
      status.online &&
      status.pending === 1,
    suspendedSale ??
      `problema ${status.problem}, emparejada ${status.paired}, pendientes ${status.pending}`,
  );
  await ask('reactivate');
  status = await restartUntil(
    start,
    (s) => s.pending === 0 && s.problem === null,
  );
  add(
    'Reactivado: envía lo que vendió suspendido, sin emparejar de nuevo',
    status.pending === 0 && status.problem === null && status.paired,
    `pendientes ${status.pending}, problema ${status.problem}`,
  );

  // 8. Revocada: pide emparejar, sigue vendiendo y conserva el outbox.
  //    Emparejada de nuevo (con su base local), envía lo pendiente.
  if (env['REVOKE'] === '1') {
    await ask('revoke');
    status = await restartUntil(start, (s) => s.problem === 'pairing-required');
    add(
      'Revocada: el servidor la rechaza sin esperar a que venza el token',
      status.problem === 'pairing-required' && !status.paired,
      `problema ${status.problem}, emparejada ${status.paired}`,
    );
    const revokedSale = await sell(setup, 1);
    add('Revocada: sigue vendiendo', revokedSale === null, revokedSale ?? '');
    const credFile = join(DIR, 'device.cred');
    const backupFile = `${credFile}.rejected`;
    add(
      'Revocada: la credencial queda apartada como respaldo, cifrada, no se borra',
      !existsSync(credFile) &&
        existsSync(backupFile) &&
        !readFileSync(backupFile).toString('latin1').includes('deviceSecret'),
      `activa ${existsSync(credFile)}, respaldo ${existsSync(backupFile)}`,
    );

    // 8a. El servidor la vuelve a aceptar (como un backend mal configurado y
    //     ya corregido): la caja vuelve sola, sin código, y envía.
    await ask('unrevoke');
    sync = await start();
    status = await waitFor(
      sync,
      (s) => s.paired && s.pending === 0 && s.problem === null,
    );
    await sync.stop();
    add(
      'Servidor corregido: vuelve sola con su credencial y envía lo que vendió revocada',
      status.paired &&
        status.pending === 0 &&
        status.problem === null &&
        existsSync(credFile) &&
        !existsSync(backupFile),
      `emparejada ${status.paired}, pendientes ${status.pending}, problema ${status.problem}, respaldo ${existsSync(backupFile)}`,
    );

    // 8b. Revocada de nuevo: se rehabilita con un código y su base.
    await ask('revoke');
    status = await restartUntil(start, (s) => s.problem === 'pairing-required');
    const revokedAgainSale = await sell(setup, 1);
    add(
      'Revocada otra vez: pide emparejar y sigue vendiendo',
      status.problem === 'pairing-required' && revokedAgainSale === null,
      revokedAgainSale ?? `problema ${status.problem}`,
    );
    const code = await ask('repair');
    // Restaurar la copia vieja en otro equipo: el servidor la rechaza porque
    // reusaría local_seq y consecutivos, y no gasta el código.
    const staleSync = await startDesktopSync({
      dataDir: staleDir,
      migrationsDir: setup.migrationsDir,
      storage: safeStorage,
      isPackaged: false,
      env: { POS_BACKEND_URL: env['POS_BACKEND_URL'] },
      appVersion: 'desktop-sync-poc',
    });
    const staleAttempt = await staleSync.service.pair(code);
    await staleSync.stop();
    add(
      'Una copia vieja de su base no puede rehabilitarla (STALE_LOCAL_DATA)',
      !staleAttempt.ok && staleAttempt.failure === 'STALE_LOCAL_DATA',
      JSON.stringify(staleAttempt),
    );
    sync = await start();
    const repaired = await sync.service.pair(code);
    await sync.stop();
    status = await restartUntil(
      start,
      (s) => s.pending === 0 && s.problem === null,
    );
    add(
      'Emparejada de nuevo con su base: envía lo que vendió revocada y descarta el respaldo',
      repaired.ok &&
        repaired.terminalId === setup.terminalId &&
        status.pending === 0 &&
        status.problem === null &&
        !existsSync(backupFile),
      repaired.ok
        ? `pendientes ${status.pending}, problema ${status.problem}, respaldo ${existsSync(backupFile)}`
        : repaired.failure,
    );
  }

  // 9. Restaurar una copia vieja sobre la caja, que conserva su credencial:
  //    no se empareja de nuevo, así que lo detecta el sync. La caja deja de
  //    vender (repetiría consecutivos DIAN) y lo avisa.
  if (env['RESTORE'] === '1') {
    restoreDatabase(staleDir);
    status = await restartUntil(start, (s) => s.problem === 'stale-local-data');
    add(
      'Base restaurada con la credencial vigente: el sync la detecta («stale-local-data»)',
      status.problem === 'stale-local-data' && status.paired,
      `problema ${status.problem}, emparejada ${status.paired}`,
    );
    const restoredSale = await sell(setup, 1);
    add(
      'Base restaurada: no vende',
      restoredSale !== null && restoredSale.includes('copia vieja'),
      restoredSale ?? 'vendió',
    );
    // La marca sobrevive a un reinicio.
    sync = await start();
    status = await sync.service.status();
    await sync.stop();
    add(
      'La marca de base vieja sobrevive al reinicio',
      status.problem === 'stale-local-data',
      `problema ${status.problem}`,
    );
  }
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
