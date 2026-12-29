/**
 * Caja Android, build de producción (`nx build app-pos -c mobile`): base
 * local, credencial y sync en `libs/pos/mobile-runtime`, que deja el puente
 * de sync en `window` como el preload de Electron.
 *
 * Pendiente: la URL del servidor de producción. Mientras sea `null`, la caja
 * vende y guarda sus eventos, y el estado dice `not-configured`.
 */
import { startMobileSync } from '@mt-pos/pos-mobile-runtime';
import { exposeShiftBridge } from './shift-bridge';

export function initPlatform(): void {
  exposeShiftBridge(startMobileSync({ backendUrl: null, appVersion: '0.0.0' }));
}
