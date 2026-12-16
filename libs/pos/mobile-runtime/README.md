# pos-mobile-runtime

Arranque de la caja Android (Capacitor). Corre en el WebView, antes de Angular, y deja en `window.mtPosSync` el mismo `SyncBridge` que el preload de Electron. La interfaz no sabe en qué envoltorio está.

- **Base local:** `@capacitor-community/sqlite` con SQLCipher (`openMobileLocalDatabase`). La frase de paso son 32 bytes aleatorios generados en la caja; el plugin la guarda cifrada con una llave del Android Keystore. Si la base existe pero la frase de paso no, no se crea otra: el estado queda en `local-db`.
- **Driver:** `capacitorSqliteDriver` pasa todo por `query` del plugin, dentro de `beginTransaction`/`commitTransaction`. No usa `run` ni `execute`: reescriben el SQL (emulan `RETURNING`, convierten DELETE, parten mal los scripts) y abren su propia transacción. Las migraciones se parten con `splitSqlStatements` de `pos-local-db`.
- **Credencial:** `SecureStorageDeviceCredentialStore` sobre `capacitor-secure-storage-plugin` (Keystore). Fuera de Android se niega a guardar: en el navegador el plugin no cifra.
- **Red:** `nativeFetch` hace las peticiones del sync con `CapacitorHttp` (lado nativo, sin CORS). El parche global de `fetch` está apagado.
- **URL del servidor:** fija por build (`apps/app-pos/src/platform/platform-init.mobile*.ts`). Solo HTTPS, salvo `localhost` (con `adb reverse`) en el APK de depuración.

Tag `platform:capacitor`: no depende de Angular, Node ni Electron.

Límites: el sync corre con la app en primer plano; el hardware aún no tiene adaptador Android.

Pruebas: `npx nx test pos-mobile-runtime` (en Node, con una conexión falsa sobre `node:sqlite` que imita `query` del plugin). El plugin real se prueba en el emulador con `tools/offline-poc/android-sync.ts`.
