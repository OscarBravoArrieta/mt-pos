// Prueba de humo del hardware dentro de Electron (fase 1, sin equipos).
// Recorre el camino real: página (como Angular) → preload compilado →
// IPC → DesktopHardware → transporte TCP → impresora virtual.
//
// Requiere `npx nx build app-pos-desktop` (usa el preload compilado). Ver README.
import { app, BrowserWindow, ipcMain } from 'electron';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GENERIC_58MM,
  GENERIC_58MM_RASTER_QR,
  GENERIC_80MM,
  type PrinterConfig,
  type PrintJobInfo,
  PrintQueue,
  qrRasterImage,
  renderReceipt,
  drawerPulseBytes,
} from '@mt-pos/pos-hardware';
import { DesktopHardware } from '../../apps/app-pos-desktop/src/hardware/desktop-hardware';
import { registerHardwareIpc } from '../../apps/app-pos-desktop/src/hardware/hardware-ipc';
import { openDesktopPrinters } from '../../apps/app-pos-desktop/src/hardware/desktop-printers';
import { registerPrinterAdminIpc } from '../../apps/app-pos-desktop/src/hardware/printer-admin-ipc';
import {
  createDesktopCashDrawer,
  registerCashDrawerIpc,
} from '../../apps/app-pos-desktop/src/hardware/cash-drawer-ipc';
import { registerPrintQueueIpc } from '../../apps/app-pos-desktop/src/hardware/print-queue-ipc';
import { openEncryptedLocalDatabase } from '../../apps/app-pos-desktop/src/local-db/open-local-database';
import { createSenderPolicy } from '../../apps/app-pos-desktop/src/hardware/sender-policy';
import { createTcpTransport } from '../../apps/app-pos-desktop/src/hardware/tcp-transport';
import {
  completeSale,
  printSaleReceipt,
  reprintSaleReceipt,
} from '@mt-pos/pos-feature-sale';
import { hashPin } from '@mt-pos/shared-authz';
import { newId } from '@mt-pos/shared-domain';
import { SAMPLE_RECEIPT } from './sample-receipt';
import { preview, startVirtualPrinter } from './virtual-printer';

const PRELOAD = join(process.cwd(), 'dist/apps/app-pos-desktop/preload.js');

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}
const keyHex = randomBytes(32).toString('hex');
const checks: Check[] = [];
const check = (name: string, ok: boolean, detail = '') =>
  checks.push({ name, ok, detail });

/** Ejecuta código en la página, como lo haría Angular, y devuelve el resultado. */
function inPage<T>(window: BrowserWindow, code: string): Promise<T> {
  return window.webContents.executeJavaScript(code, true) as Promise<T>;
}

const bytesLiteral = (bytes: Uint8Array) =>
  `new Uint8Array([${Array.from(bytes).join(',')}])`;

async function main() {
  const virtual80 = await startVirtualPrinter({ width: 48 });
  const virtual58 = await startVirtualPrinter({ width: 32 });
  const virtualRaster = await startVirtualPrinter({ width: 32 });
  const printers: PrinterConfig[] = [
    {
      id: 'caja',
      name: 'Caja 80 mm',
      profile: GENERIC_80MM,
      receipt: false,
      opensDrawer: false,
      connection: { kind: 'network', host: '127.0.0.1', port: virtual80.port },
    },
    {
      id: 'angosta',
      name: 'Caja 58 mm',
      profile: GENERIC_58MM,
      receipt: false,
      opensDrawer: false,
      connection: { kind: 'network', host: '127.0.0.1', port: virtual58.port },
    },
    {
      id: 'sin-qr',
      name: 'Caja 58 mm sin QR nativo',
      profile: GENERIC_58MM_RASTER_QR,
      receipt: false,
      opensDrawer: false,
      connection: {
        kind: 'network',
        host: '127.0.0.1',
        port: virtualRaster.port,
      },
    },
    // Puerto cerrado: impresora apagada.
    {
      id: 'apagada',
      name: 'Apagada',
      profile: GENERIC_80MM,
      receipt: false,
      opensDrawer: false,
      connection: { kind: 'network', host: '127.0.0.1', port: 1 },
    },
    // Dirección que no responde (TEST-NET-1, RFC 5737): agota el tiempo.
    {
      id: 'perdida',
      name: 'Sin respuesta',
      profile: GENERIC_80MM,
      receipt: false,
      opensDrawer: false,
      connection: { kind: 'network', host: '192.0.2.1', port: 9100 },
    },
    {
      id: 'usb',
      name: 'USB',
      profile: GENERIC_80MM,
      receipt: false,
      opensDrawer: false,
      connection: { kind: 'windows-spooler', printerName: 'POS-80' },
    },
  ];
  const shellUrl = 'data:text/html,<title>caja</title>';
  const senders = createSenderPolicy((url) => url === shellUrl);
  const hardware = new DesktopHardware({
    printers,
    transports: { network: createTcpTransport() },
    timeoutMs: 3000,
  });
  registerHardwareIpc(ipcMain, hardware, (event) => senders.isTrusted(event));

  // Cola de impresión sobre la base local cifrada, como en main.ts.
  const dataDir = mkdtempSync(join(tmpdir(), 'mt-pos-cola-'));
  const openQueue = () => {
    const local = openEncryptedLocalDatabase({
      path: join(dataDir, 'caja.db'),
      keyHex,
      migrationsDir: join(process.cwd(), 'libs/pos/local-db/migrations'),
    });
    const queue = new PrintQueue({
      db: local.db,
      hardware,
      schedule: (run, ms) => {
        const handle = setTimeout(run, ms);
        return { cancel: () => clearTimeout(handle) };
      },
    });
    return { local, queue };
  };
  let current = openQueue();
  // Delega en la cola abierta: la prueba la reinicia.
  registerPrintQueueIpc(
    ipcMain,
    {
      enqueue: (job) => current.queue.enqueue(job),
      list: () => current.queue.list(),
      retry: (id) => current.queue.retry(id),
      dismiss: (id) => current.queue.dismiss(id),
    },
    (event) => senders.isTrusted(event),
  );
  await current.queue.start();

  const webPreferences = {
    preload: PRELOAD,
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
  };
  const window = new BrowserWindow({ show: false, webPreferences });
  senders.trust(window.webContents);
  await window.loadURL(shellUrl);

  // 1. La página solo ve el puente, sin Node ni direcciones.
  const surface = await inPage<{ keys: string[]; hasRequire: boolean }>(
    window,
    `({ keys: Object.keys(window.mtPosHardware ?? {}), hasRequire: typeof require !== 'undefined' })`,
  );
  check(
    'Puente expuesto sin Node',
    surface.keys.join(',') === 'listPrinters,print' && !surface.hasRequire,
    JSON.stringify(surface),
  );

  const list = await inPage<{ ok: boolean; value: Record<string, unknown>[] }>(
    window,
    `window.mtPosHardware.listPrinters()`,
  );
  const leaks = list.value.some(
    (p) => 'connection' in p || JSON.stringify(p).includes('127.0.0.1'),
  );
  check(
    'listPrinters no expone direcciones',
    list.ok && list.value.length === printers.length && !leaks,
    `${list.value.length} impresoras`,
  );

  // 2. Tiquete de 80 mm con cajón, enviado desde la página.
  const receipt80 = renderReceipt(SAMPLE_RECEIPT, GENERIC_80MM);
  const printed = await inPage<{ ok: boolean }>(
    window,
    `window.mtPosHardware.print('caja', ${bytesLiteral(receipt80)})`,
  );
  const job80 = virtual80.jobs.at(-1);
  const text80 = job80?.ticket.lines.join('\n') ?? '';
  check(
    'Tiquete 80 mm llega completo',
    printed.ok && job80?.bytes.length === receipt80.length,
    `${receipt80.length} bytes`,
  );
  check(
    'Tildes y ñ legibles',
    ['Bogotá', 'Muñoz', 'Café', '¡vuelva pronto!'].every((t) =>
      text80.includes(t),
    ),
  );
  check(
    'QR fiscal intacto',
    job80?.ticket.qrPrinted[0] === SAMPLE_RECEIPT.qr,
    job80?.ticket.qrPrinted[0] ?? '',
  );
  check(
    'Corte sin pulso de cajón (va aparte)',
    job80?.ticket.cuts === 1 && job80.ticket.drawerPulses === 0,
  );
  check('Sin bytes desconocidos', job80?.ticket.unknown.length === 0);

  // 3. 58 mm: ninguna línea pasa de 32 columnas.
  const receipt58 = renderReceipt(SAMPLE_RECEIPT, GENERIC_58MM);
  await inPage(
    window,
    `window.mtPosHardware.print('angosta', ${bytesLiteral(receipt58)})`,
  );
  const job58 = virtual58.jobs.at(-1);
  const widest = Math.max(
    ...(job58?.ticket.lines.map((l) => [...l].length) ?? [99]),
  );
  check(
    'Tiquete 58 mm cabe en 32 columnas',
    widest <= 32,
    `línea más ancha: ${widest}`,
  );

  // 3b. 58 mm sin QR nativo: el QR llega como imagen, punto por punto.
  const receiptRaster = renderReceipt(SAMPLE_RECEIPT, GENERIC_58MM_RASTER_QR);
  await inPage(
    window,
    `window.mtPosHardware.print('sin-qr', ${bytesLiteral(receiptRaster)})`,
  );
  const jobRaster = virtualRaster.jobs.at(-1);
  const image = jobRaster?.ticket.rasterImages[0];
  const expectedImage = qrRasterImage(SAMPLE_RECEIPT.qr ?? '', {
    widthDots: GENERIC_58MM_RASTER_QR.printableDots,
    moduleSize: 4,
    errorCorrection: 'M',
  });
  check(
    'QR en imagen ráster intacto (sin QR nativo)',
    jobRaster?.bytes.length === receiptRaster.length &&
      jobRaster.ticket.qrPrinted.length === 0 &&
      jobRaster.ticket.unknown.length === 0 &&
      image?.height === expectedImage.height &&
      image.data.length === expectedImage.data.length &&
      image.data.every((b, i) => b === expectedImage.data[i]),
    image
      ? `${image.widthDots} × ${image.height} puntos, ${receiptRaster.length} bytes`
      : 'sin imagen',
  );

  // 4. La interfaz no puede abrir el cajón imprimiendo: va por su canal (9d).
  const jobsBeforePulse = virtual80.jobs.length;
  const rawPulse = await inPage<{ ok: boolean; kind?: string }>(
    window,
    `window.mtPosHardware.print('caja', ${bytesLiteral(drawerPulseBytes(GENERIC_80MM))})`,
  );
  check(
    'Pulso de cajón como impresión → rechazado',
    rawPulse.kind === 'invalid' && virtual80.jobs.length === jobsBeforePulse,
  );

  // 5. Tres tiquetes a la vez a la misma impresora: llegan enteros y en orden.
  const before = virtual80.jobs.length;
  const sizes = [1, 2, 3].map((n) =>
    renderReceipt(
      { ...SAMPLE_RECEIPT, details: [`No. POS-${1000 + n}`] },
      GENERIC_80MM,
    ),
  );
  await inPage(
    window,
    `Promise.all([${sizes.map((b) => `window.mtPosHardware.print('caja', ${bytesLiteral(b)})`).join(',')}])`,
  );
  const order = virtual80.jobs
    .slice(before)
    .map((j) => j.ticket.lines.find((l) => l.startsWith('No. POS-')));
  check(
    'Trabajos simultáneos en cola, sin mezclarse',
    order.join(',') === 'No. POS-1001,No. POS-1002,No. POS-1003',
    order.join(', '),
  );

  // 6. Errores que la interfaz debe poder distinguir.
  type Result = { ok: boolean; kind?: string; message?: string };
  const call = (args: string) =>
    inPage<Result>(window, `window.mtPosHardware.print(${args})`);
  const t0 = Date.now();
  const off = await call(`'apagada', new Uint8Array([27,64])`);
  check(
    'Impresora apagada → offline',
    !off.ok && off.kind === 'offline',
    `${off.message} (${Date.now() - t0} ms)`,
  );
  const t1 = Date.now();
  const lost = await call(`'perdida', new Uint8Array([27,64])`);
  check(
    'Sin respuesta → timeout',
    !lost.ok && lost.kind === 'timeout',
    `${lost.message} (${Date.now() - t1} ms)`,
  );
  const usb = await call(`'usb', new Uint8Array([27,64])`);
  check(
    'USB aún no soportado → unsupported',
    !usb.ok && usb.kind === 'unsupported',
    usb.message ?? '',
  );
  const unknown = await call(`'otra', new Uint8Array([27,64])`);
  const empty = await call(`'caja', new Uint8Array([])`);
  const notBytes = await call(`'caja', 'texto'`);
  const tooBig = await call(`'caja', new Uint8Array(1024 * 1024 + 1)`);
  check(
    'Peticiones inválidas → invalid',
    [unknown, empty, notBytes, tooBig].every(
      (r) => !r.ok && r.kind === 'invalid',
    ),
    [unknown, empty, notBytes, tooBig].map((r) => r.message).join(' | '),
  );

  // 7. Comportamientos de la impresora.
  virtual80.behavior = 'no-close';
  const t2 = Date.now();
  const noClose = await inPage<Result>(
    window,
    `window.mtPosHardware.print('caja', ${bytesLiteral(receipt80)})`,
  );
  check(
    'Impresora que no cierra → impreso tras el margen',
    noClose.ok,
    `${Date.now() - t2} ms`,
  );
  virtual80.behavior = 'reset';
  const reset = await inPage<Result>(
    window,
    `window.mtPosHardware.print('caja', ${bytesLiteral(receipt80)})`,
  );
  check(
    'Impresora que corta la conexión → uncertain (no se reintenta solo)',
    !reset.ok && reset.kind === 'uncertain',
    `${reset.kind}: ${reset.message}`,
  );
  virtual80.behavior = 'hang';
  const hang = await inPage<Result>(
    window,
    `window.mtPosHardware.print('caja', ${bytesLiteral(receipt80)})`,
  );
  // Hallazgo, no falla: con TCP raw la caja no puede saber si la impresora leyó.
  check(
    'Impresora colgada: la caja lo da por impreso (límite de TCP raw)',
    hang.ok,
    'se necesita DLE EOT para confirmar',
  );
  virtual80.behavior = 'normal';

  // 8. Una ventana que no es de la caja no puede imprimir.
  const intruder = new BrowserWindow({ show: false, webPreferences });
  await intruder.loadURL('data:text/html,<title>otra</title>');
  const denied = await inPage<Result>(
    intruder,
    `window.mtPosHardware.print('caja', new Uint8Array([27,64]))`,
  );
  check(
    'Ventana no autorizada → rechazada',
    !denied.ok && denied.kind === 'invalid',
    denied.message ?? '',
  );

  // 9. Ningún error que llega a la interfaz revela direcciones.
  const messages = [off, lost, reset, denied].map((r) => r.message ?? '');
  check(
    'Errores sin host ni puerto',
    messages.every((m) => !/127\.0\.0\.1|192\.0\.2\.1|:\d{2,5}/.test(m)),
    messages.join(' | '),
  );

  // 9b. Cola persistente: la impresora está apagada, la caja se reinicia y el
  // tiquete sale una sola vez cuando la impresora vuelve.
  type ListResult = { ok: boolean; value: PrintJobInfo[] };
  const list80 = () =>
    inPage<ListResult>(window, `window.mtPosPrintQueue.list()`);
  const until = async (done: () => Promise<boolean>) => {
    const limit = Date.now() + 15_000;
    while (Date.now() < limit) {
      if (await done()) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
  };
  const port80 = virtual80.port;
  await virtual80.close();
  const queued = await inPage<Result>(
    window,
    `window.mtPosPrintQueue.enqueue({ printerId: 'caja', kind: 'RECEIPT', bytes: ${bytesLiteral(receipt80)} })`,
  );
  const tried = await until(async () => {
    const [job] = (await list80()).value;
    return job?.status === 'PENDING' && job.errorKind === 'offline';
  });
  check('Cola: impresora apagada → pendiente', queued.ok && tried);

  await current.queue.stop();
  current.local.close();
  const revived = await startVirtualPrinter({ port: port80, width: 48 });
  current = openQueue();
  await current.queue.start();
  const emptied = await until(async () => (await list80()).value.length === 0);
  const [queuedJob] = revived.jobs;
  check(
    'Cola: tras reiniciar la caja, el tiquete sale una vez y completo',
    emptied &&
      revived.jobs.length === 1 &&
      Buffer.from(queuedJob.bytes).equals(Buffer.from(receipt80)),
    `${revived.jobs.length} trabajo(s)`,
  );

  revived.behavior = 'reset';
  await inPage(
    window,
    `window.mtPosPrintQueue.enqueue({ printerId: 'caja', kind: 'RECEIPT', label: 'POS-128', bytes: ${bytesLiteral(receipt80)} })`,
  );
  const review = await until(async () => {
    const [job] = (await list80()).value;
    return job?.status === 'FAILED' && job.errorKind === 'uncertain';
  });
  revived.behavior = 'normal';
  const [doubtful] = (await list80()).value;
  check(
    'Cola: conexión cortada → por revisar con su número, sin repetirse',
    review && doubtful?.label === 'POS-128',
  );
  const retried = await inPage<Result & { value?: boolean }>(
    window,
    `window.mtPosPrintQueue.retry('${doubtful?.id}')`,
  );
  const reprinted = await until(async () => revived.jobs.length === 2);
  check('Cola: el cajero la reimprime', retried.value === true && reprinted);
  const deniedQueue = await inPage<Result>(
    intruder,
    `window.mtPosPrintQueue.list()`,
  );
  const badJob = await inPage<Result>(
    window,
    `window.mtPosPrintQueue.enqueue({ printerId: 'caja', kind: 'DRAWER', bytes: new Uint8Array([1]) })`,
  );
  check(
    'Cola: ventana no autorizada y trabajo inválido → rechazados',
    deniedQueue.kind === 'invalid' && badJob.kind === 'invalid',
  );
  // 9c. Configurar impresoras: PIN, red local y cambio sin reiniciar.
  const pin = '482915';
  const ana = newId();
  const terminalId = newId();
  await current.local.db.transaction(async (tx) => {
    await tx.execute(
      'INSERT INTO pos_user (id, name, pin_hash, active) VALUES (?, ?, ?, 1)',
      [ana, 'Ana', await hashPin(pin)],
    );
    await tx.execute(
      'INSERT INTO pos_role (id, name, rules) VALUES (?, ?, ?)',
      [
        'sup',
        'supervisor',
        '[{"action":"update","subject":"Printer"},{"action":"create","subject":"CashMovement"}]',
      ],
    );
    await tx.execute(
      'INSERT INTO pos_user_role (user_id, role_id) VALUES (?, ?)',
      [ana, 'sup'],
    );
    await tx.execute('INSERT INTO terminal_config VALUES (1, ?, ?, ?)', [
      terminalId,
      terminalId,
      terminalId,
    ]);
  });
  const legacyFile = join(dataDir, 'printers.json');
  writeFileSync(
    legacyFile,
    JSON.stringify([
      {
        id: 'vieja',
        name: 'Vieja',
        profile: 'generic-80mm',
        connection: { kind: 'network', host: '127.0.0.1', port: 1 },
      },
      {
        id: 'afuera',
        name: 'Afuera',
        profile: 'generic-80mm',
        connection: { kind: 'network', host: '8.8.8.8' },
      },
    ]),
  );
  registerPrinterAdminIpc(
    ipcMain,
    await openDesktopPrinters({ db: current.local.db, hardware, legacyFile }),
    (event) => senders.isTrusted(event),
  );
  type AdminResult = {
    ok: boolean;
    failure?: string;
    value?: { session: string };
  };
  const adminCall = (code: string) =>
    inPage<AdminResult>(window, `window.mtPosPrinterAdmin.${code}`);
  const imported = await inPage<{ value: { id: string }[] }>(
    window,
    `window.mtPosHardware.listPrinters()`,
  );
  check(
    'Impresoras: importa printers.json y omite la IP pública',
    imported.value.map((p) => p.id).join() === 'vieja',
  );
  const wrongPin = await adminCall(`unlock('${ana}', '111222')`);
  const noSession = await adminCall(`remove('x', 'vieja')`);
  const unlocked = await adminCall(`unlock('${ana}', '${pin}')`);
  check(
    'Impresoras: sin PIN no hay cambios',
    wrongPin.failure === 'WRONG_PIN' &&
      noSession.failure === 'SESSION_EXPIRED' &&
      unlocked.ok,
  );
  const saveTo = (host: string) =>
    adminCall(
      `save('${unlocked.value?.session}', { id: 'vieja', name: 'Nueva', profileId: 'generic-80mm', connection: { kind: 'network', host: '${host}', port: ${port80} }, receipt: true, opensDrawer: true })`,
    );
  const publicIp = await saveTo('8.8.8.8');
  const moved = await saveTo('127.0.0.1');
  const jobsBefore = revived.jobs.length;
  const drawer = await adminCall(
    `openDrawer('${unlocked.value?.session}', 'vieja')`,
  );
  check(
    'Impresoras: rechaza una IP pública y aplica el cambio sin reiniciar',
    publicIp.failure === 'INVALID_ADDRESS' &&
      moved.ok &&
      drawer.ok &&
      revived.jobs.length === jobsBefore + 1 &&
      revived.jobs.at(-1)?.ticket.drawerPulses === 1,
  );

  // 9d. Cajón sin venta: PIN y motivo, registro con su evento y un solo pulso.
  registerCashDrawerIpc(
    ipcMain,
    createDesktopCashDrawer(current.local.db, hardware),
    (event) => senders.isTrusted(event),
  );
  const openDrawer = (reason: string, code = pin) =>
    inPage<{ ok: boolean; failure?: string }>(
      window,
      `window.mtPosCashDrawer.open({ userId: '${ana}', pin: '${code}', printerId: 'vieja', reason: '${reason}', note: null })`,
    );
  const openings = () =>
    current.local.db.transaction((tx) =>
      tx.query<{ reason: string; event_type: string }>(
        `SELECT d.reason, o.event_type FROM drawer_opening d
           JOIN outbox o ON o.aggregate_id = d.id ORDER BY o.local_seq`,
        [],
      ),
    );
  const pulsesBefore = revived.jobs.length;
  const badPin = await openDrawer('GIVE_CHANGE', '111222');
  const noReason = await openDrawer('OTHER');
  const refusedPulses = revived.jobs.length - pulsesBefore;
  const allowed = await openDrawer('GIVE_CHANGE');
  check(
    'Cajón: sin PIN o sin motivo no abre; con ellos, un pulso',
    badPin.failure === 'WRONG_PIN' &&
      noReason.failure === 'INVALID_REASON' &&
      refusedPulses === 0 &&
      allowed.ok &&
      revived.jobs.length === pulsesBefore + 1 &&
      revived.jobs.at(-1)?.ticket.drawerPulses === 1,
  );
  const recorded = await openings();
  check(
    'Cajón: cada apertura queda con su evento, también la de prueba',
    recorded.map((o) => o.reason).join() === 'PRINTER_TEST,GIVE_CHANGE' &&
      recorded.every((o) => o.event_type === 'DrawerOpened'),
    recorded.map((o) => o.reason).join(', '),
  );

  // 9e. Tiquete del cobro: la venta se confirma con la impresora apagada, y al
  // prenderla sale una sola vez. Otro pedido sale marcado como copia.
  const water = newId();
  const cash = newId();
  await current.local.db.transaction(async (tx) => {
    const run = (sql: string, params: (string | number)[]) =>
      tx.execute(sql, params);
    await run('UPDATE pos_role SET rules = ?', [
      '[{"action":["create","read"],"subject":"Sale"}]',
    ]);
    await run(
      `INSERT INTO sync_state (id, terminal_id, online, clock_skew_ms, initial_pull_at)
       VALUES (1, ?, 1, 0, '2026-01-01T00:00:00.000Z')
       ON CONFLICT (id) DO UPDATE SET clock_skew_ms = 0,
         initial_pull_at = excluded.initial_pull_at`,
      [terminalId],
    );
    await run(
      "INSERT INTO catalog_variant (id, sku, name, price) VALUES (?, 'AGUA', 'Agua 600 ml', '2000.00')",
      [water],
    );
    await run(
      "INSERT INTO payment_method (id, code, name, type, allows_change) VALUES (?, 'CASH', 'Efectivo', 'CASH', 1)",
      [cash],
    );
    await run(
      `INSERT INTO numbering_cursor (numbering_range_id, document_type, prefix, range_to, next_number, valid_to)
       VALUES (?, 'POS_EQUIVALENT', 'CJ', 5000, 127, '2099-12-31')`,
      [newId()],
    );
  });
  await revived.close();
  const now = () => new Date();
  const receipts = {
    db: current.local.db,
    queue: current.queue,
    now,
    onError: (error: unknown) => console.error(error),
  };
  const sale = await completeSale(
    current.local.db,
    { terminalId, now },
    {
      saleId: newId(),
      cashierId: ana,
      lines: [{ variantId: water, quantity: '2' }],
      payment: { paymentMethodId: cash, tendered: '5000' },
    },
  );
  const firstPrint = await printSaleReceipt(receipts, sale.saleId);
  const waiting = await until(
    async () =>
      (await list80()).value.at(-1)?.errorKind === 'offline' &&
      (await list80()).value.at(-1)?.label === 'CJ127',
  );
  const again = await printSaleReceipt(receipts, sale.saleId);
  const powered = await startVirtualPrinter({ port: port80, width: 48 });
  const saleOut = await until(
    async () => (await list80()).value.length === 0 && powered.jobs.length > 0,
  );
  const saleText = powered.jobs[0]?.ticket.lines.join('\n') ?? '';
  check(
    'Cobro: con la impresora apagada queda en cola y al prenderla sale una vez',
    firstPrint === 'QUEUED' &&
      waiting &&
      again === 'ALREADY_QUEUED' &&
      saleOut &&
      powered.jobs.length === 1 &&
      ['CJ127', 'Agua 600 ml', '$ 4.000', '1.000', 'Cajero: Ana'].every((t) =>
        saleText.includes(t),
      ) &&
      !saleText.includes('COPIA'),
    `${firstPrint}, ${again}, ${powered.jobs.length} trabajo(s)`,
  );
  const copy = await reprintSaleReceipt(receipts, {
    saleId: sale.saleId,
    userId: ana,
  });
  await until(async () => powered.jobs.length === 2);
  check(
    'Cobro: la reimpresión sale como COPIA',
    copy === 'QUEUED' &&
      powered.jobs[1]?.ticket.lines.join('\n').includes('COPIA') === true,
  );

  await current.queue.stop();
  current.local.close();
  rmSync(dataDir, { recursive: true, force: true });

  // 10. La ventana de la caja, si llega a otra página, pierde el acceso.
  await window.loadURL('data:text/html,<title>evil</title>');
  const navigated = await inPage<Result>(
    window,
    `window.mtPosHardware.print('caja', new Uint8Array([27,64]))`,
  );
  check(
    'Ventana de la caja en otra URL → rechazada',
    !navigated.ok && navigated.kind === 'invalid',
    navigated.message ?? '',
  );

  console.log(
    `\nTiquete recibido por la impresora virtual (80 mm):\n${job80 ? preview(job80.ticket, 48) : '(nada)'}\n`,
  );
  for (const c of checks)
    console.log(
      `${c.ok ? 'OK   ' : 'FALLA'} ${c.name}${c.detail ? ` — ${c.detail}` : ''}`,
    );
  const passed = checks.filter((c) => c.ok).length;
  console.log(
    `\n${passed} de ${checks.length}: ${passed === checks.length ? 'PRUEBA SUPERADA' : 'PRUEBA FALLIDA'}`,
  );
  await Promise.all([
    powered.close(),
    virtual58.close(),
    virtualRaster.close(),
  ]);
  app.exit(passed === checks.length ? 0 : 1);
}

void app.whenReady().then(() =>
  main().catch((error: unknown) => {
    console.error(error);
    app.exit(1);
  }),
);
