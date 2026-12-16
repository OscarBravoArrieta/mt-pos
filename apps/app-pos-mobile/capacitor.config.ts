import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Envoltorio Capacitor de la caja (appPos en Android).
 * Empaqueta la salida de `nx build app-pos -c mobile` (o `mobile-development`);
 * no tiene código Angular propio. El arranque de la caja (base local, sync,
 * credencial) está en `libs/pos/mobile-runtime`.
 * El appId es provisional hasta definir el dominio de la marca.
 */
const config: CapacitorConfig = {
  appId: 'co.mtpos.pos',
  appName: 'POS',
  webDir: '../../dist/apps/app-pos-mobile-web/browser',
  // Sin registro de llamadas a plugins en logcat, tampoco en depuración: con
  // él quedarían en el log el código de emparejamiento y la credencial de la
  // caja al guardarla (regla 13).
  loggingBehavior: 'none',
  plugins: {
    // Base local cifrada con SQLCipher; la frase de paso la guarda el plugin
    // con una llave del Android Keystore (libs/pos/mobile-runtime).
    CapacitorSQLite: {
      androidIsEncryption: true,
    },
    // Sin el parche global de fetch: el sync usa CapacitorHttp directamente
    // y el resto de la app sigue con el fetch del WebView.
    CapacitorHttp: {
      enabled: false,
    },
  },
};

export default config;
