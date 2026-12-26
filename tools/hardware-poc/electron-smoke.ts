// Prueba de humo del hardware dentro de Electron (fase 1, sin equipos).
// Recorre el camino real: página (como Angular) → preload compilado →
// IPC → DesktopHardware → transporte TCP → impresora virtual.
//
// Requiere `npx nx build app-pos-desktop` (usa el preload compilado). Ver README.
import { app, BrowserWindow, ipcMain } from 'electron';
import { join } from 'node:path';
import {
  GENERIC_58MM,
  GENERIC_58MM_RASTER_QR,
  GENERIC_80MM,
  type PrinterConfig,
  qrRasterImage,
  renderReceipt,
  drawerPulseBytes,
} from '@mt-pos/pos-hardware';
import { DesktopHardware } from '../../apps/app-pos-desktop/src/hardware/desktop-hardware';
import { registerHardwareIpc } from '../../apps/app-pos-desktop/src/hardware/hardware-ipc';
import { createSenderPolicy } from '../../apps/app-pos-desktop/src/hardware/sender-policy';
import { createTcpTransport } from '../../apps/app-pos-desktop/src/hardware/tcp-transport';
import { SAMPLE_RECEIPT } from './sample-receipt';
import { preview, startVirtualPrinter } from './virtual-printer';

const PRELOAD = join(process.cwd(), 'dist/apps/app-pos-desktop/preload.js');

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}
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
      connection: { kind: 'network', host: '127.0.0.1', port: virtual80.port },
    },
    {
      id: 'angosta',
      name: 'Caja 58 mm',
      profile: GENERIC_58MM,
      connection: { kind: 'network', host: '127.0.0.1', port: virtual58.port },
    },
    {
      id: 'sin-qr',
      name: 'Caja 58 mm sin QR nativo',
      profile: GENERIC_58MM_RASTER_QR,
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
      connection: { kind: 'network', host: '127.0.0.1', port: 1 },
    },
    // Dirección que no responde (TEST-NET-1, RFC 5737): agota el tiempo.
    {
      id: 'perdida',
      name: 'Sin respuesta',
      profile: GENERIC_80MM,
      connection: { kind: 'network', host: '192.0.2.1', port: 9100 },
    },
    {
      id: 'usb',
      name: 'USB',
      profile: GENERIC_80MM,
      connection: { kind: 'windows-spooler', printerName: 'POS-80' },
    },
  ];
  const shellUrl = 'data:text/html,<title>caja</title>';
  const senders = createSenderPolicy((url) => url === shellUrl);
  registerHardwareIpc(
    ipcMain,
    new DesktopHardware({
      printers,
      transports: { network: createTcpTransport() },
      timeoutMs: 3000,
    }),
    (event) => senders.isTrusted(event),
  );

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
  const receipt80 = renderReceipt(SAMPLE_RECEIPT, GENERIC_80MM, {
    openDrawer: true,
  });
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
    'Corte y pulso de cajón',
    job80?.ticket.cuts === 1 && job80.ticket.drawerPulses === 1,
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

  // 4. Apertura del cajón sola.
  await inPage(
    window,
    `window.mtPosHardware.print('caja', ${bytesLiteral(drawerPulseBytes(GENERIC_80MM))})`,
  );
  check(
    'Apertura de cajón sin venta',
    virtual80.jobs.at(-1)?.ticket.drawerPulses === 1 &&
      virtual80.jobs.at(-1)?.ticket.cuts === 0,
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
    virtual80.close(),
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
