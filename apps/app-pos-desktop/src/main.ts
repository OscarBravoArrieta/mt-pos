/**
 * Proceso principal de Electron para la caja (appPos en escritorio).
 *
 * Solo crea la ventana que carga el shell Angular de `app-pos`. Los
 * adaptadores de hardware (impresora ESC/POS, cajón, báscula) y SQLite
 * llegarán aquí detrás de `HardwarePort`; Angular nunca habla con
 * dispositivos directamente (regla 11 de CLAUDE.md).
 */
import { app, BrowserWindow } from 'electron';
import { join } from 'node:path';

// En desarrollo se carga el servidor de `nx serve app-pos`.
const devServerUrl = process.env['POS_DEV_SERVER_URL'];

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

  if (devServerUrl) {
    void window.loadURL(devServerUrl);
  } else {
    // Salida de `nx build app-pos`. El empaquetado (instalador y protocolo
    // propio para servir el shell) se define en la prueba de concepto.
    void window.loadFile(
      join(__dirname, '..', 'app-pos', 'browser', 'index.html'),
    );
  }

  return window;
}

void app.whenReady().then(() => {
  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
