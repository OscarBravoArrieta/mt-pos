/**
 * Proceso principal de Electron para la caja (appPos en escritorio).
 *
 * Crea la ventana que carga el shell Angular de `app-pos` y atiende el
 * hardware detrás de `HardwarePort`: Angular nunca habla con dispositivos
 * directamente (regla 11 de CLAUDE.md); pide por IPC y este proceso envía los
 * bytes a la impresora.
 *
 * También abre la base local cifrada y corre el sync con el servidor
 * (`sync/desktop-sync.ts`). La interfaz solo ve su estado y empareja la caja.
 */
import { app, BrowserWindow, ipcMain, safeStorage, session } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  openRegisterDrawer,
  type PrinterAdmin,
  PrintQueue,
} from '@mt-pos/pos-hardware';
import { DesktopHardware } from './hardware/desktop-hardware';
import { registerHardwareIpc } from './hardware/hardware-ipc';
import {
  createDesktopCashDrawer,
  registerCashDrawerIpc,
} from './hardware/cash-drawer-ipc';
import { registerPrintQueueIpc } from './hardware/print-queue-ipc';
import { openDesktopPrinters } from './hardware/desktop-printers';
import { registerPrinterAdminIpc } from './hardware/printer-admin-ipc';
import { createSenderPolicy, devServerUrl } from './hardware/sender-policy';
import { createTcpTransport } from './hardware/tcp-transport';
import { createShiftDesk } from '@mt-pos/pos-feature-sale';
import { withDrawerWait } from './shift/drawer-wait';
import { registerShiftIpc } from './shift/shift-ipc';
import { type DesktopSync, startDesktopSync } from './sync/desktop-sync';
import { registerSyncIpc } from './sync/sync-ipc';

// En desarrollo se carga el servidor de `nx serve app-pos` (nunca en el instalador).
const devServer = devServerUrl(
  app.isPackaged,
  process.env['POS_DEV_SERVER_URL'],
);
const shellFile = join(__dirname, '..', 'app-pos', 'browser', 'index.html');
const shellDir = pathToFileURL(
  join(__dirname, '..', 'app-pos', 'browser'),
).href;

/** Solo el shell de la caja: el servidor de desarrollo o los archivos locales. */
function isShellUrl(value: string): boolean {
  if (devServer) return new URL(value).origin === devServer.origin;
  return value.startsWith(`${shellDir}/`);
}

const senders = createSenderPolicy(isShellUrl);

function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  senders.trust(window.webContents);

  // La ventana de la caja no sale del shell ni abre ventanas nuevas: un sitio
  // externo heredaría el preload y el acceso a la impresora y al cajón.
  window.webContents.on('will-navigate', (event, url) => {
    if (!isShellUrl(url)) event.preventDefault();
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  if (devServer) {
    void window.loadURL(devServer.href);
  } else {
    // Salida de `nx build app-pos`. El empaquetado (instalador y protocolo
    // propio para servir el shell) se define en la prueba de concepto.
    void window.loadFile(shellFile);
  }

  return window;
}

let desktopSync: DesktopSync | null = null;
let printQueue: PrintQueue | null = null;

/** Cuánto espera el cierre a un envío en curso. */
const PRINT_STOP_MS = 3_000;

/**
 * Detiene la cola antes de cerrar la base. Si un envío no termina a tiempo, se
 * cierra igual: ese trabajo queda «por revisar» en el próximo arranque.
 */
async function stopPrintQueue(): Promise<void> {
  await Promise.race([
    printQueue?.stop(),
    new Promise((resolve) => setTimeout(resolve, PRINT_STOP_MS)),
  ]);
}

void app.whenReady().then(async () => {
  // La caja no pide cámara, micrófono, USB ni otros permisos del navegador.
  session.defaultSession.setPermissionRequestHandler(
    (_wc, _permission, callback) => callback(false),
  );

  // Fase 1: solo red (TCP 9100).
  const hardware = new DesktopHardware({
    transports: { network: createTcpTransport() },
  });
  registerHardwareIpc(ipcMain, hardware, (event) => senders.isTrusted(event));

  desktopSync = await startDesktopSync({
    dataDir: app.getPath('userData'),
    migrationsDir: join(__dirname, 'migrations'),
    storage: safeStorage,
    isPackaged: app.isPackaged,
    env: process.env,
    appVersion: app.getVersion(),
  });
  registerSyncIpc(ipcMain, desktopSync.service, (event) =>
    senders.isTrusted(event),
  );
  let printerAdmin: PrinterAdmin | null = null;
  if (desktopSync.db) {
    try {
      printerAdmin = await openDesktopPrinters({
        db: desktopSync.db,
        hardware,
        legacyFile: join(app.getPath('userData'), 'printers.json'),
      });
    } catch (error) {
      // Imprimir nunca condiciona la venta (regla 1): la caja abre igual.
      console.error('[impresoras] no se pudieron cargar:', error);
    }
    printQueue = new PrintQueue({
      db: desktopSync.db,
      hardware,
      schedule: (run, ms) => {
        const handle = setTimeout(run, ms);
        handle.unref();
        return { cancel: () => clearTimeout(handle) };
      },
      onError: (error) => console.error('[impresión]', error),
    });
    // Después de cargar las impresoras: sin ellas, lo pendiente fallaría.
    if (printerAdmin) void printQueue.start();
  }
  registerPrinterAdminIpc(ipcMain, printerAdmin, (event) =>
    senders.isTrusted(event),
  );
  registerCashDrawerIpc(
    ipcMain,
    desktopSync.db && createDesktopCashDrawer(desktopSync.db, hardware),
    (event) => senders.isTrusted(event),
  );
  registerShiftIpc(
    ipcMain,
    desktopSync.db &&
      createShiftDesk(
        desktopSync.db,
        { now: () => new Date() },
        (error) => console.error('[turnos]', error),
        () => withDrawerWait(openRegisterDrawer(hardware)),
      ),
    (event) => senders.isTrusted(event),
  );
  registerPrintQueueIpc(ipcMain, printQueue, (event) =>
    senders.isTrusted(event),
  );
  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('will-quit', (event) => {
  const sync = desktopSync;
  if (!sync) return;
  desktopSync = null;
  // La base local se cierra cuando termina el ciclo de sync en curso; luego sí
  // se sale (la segunda vez ya no hay nada que esperar).
  event.preventDefault();
  void stopPrintQueue()
    .then(() => sync.stop())
    .finally(() => app.quit());
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
