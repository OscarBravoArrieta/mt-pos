/**
 * Caja Android, build de desarrollo (`nx build app-pos -c mobile-development`):
 * habla con el backend del equipo por `adb reverse tcp:3000 tcp:3000`
 * (`localhost` en el teléfono o el emulador; el APK de depuración permite HTTP
 * solo hacia él) y expone los ganchos de la prueba e2e
 * (tools/offline-poc/android-sync.ts). No usa `10.0.2.2`: en los emuladores
 * recientes la app sale por wifi, donde esa dirección es el router virtual y
 * no el equipo.
 *
 * Nada de este archivo entra al build de producción.
 */
import { startMobileSync } from '@mt-pos/pos-mobile-runtime';
import { exposeE2eHooks } from './e2e-hooks';
import { exposeShiftBridge } from './shift-bridge';

export function initPlatform(): void {
  const runtime = startMobileSync({
    backendUrl: 'http://localhost:3000/api/graphql',
    appVersion: '0.0.0-dev',
  });
  exposeShiftBridge(runtime);
  exposeE2eHooks(runtime);
}
