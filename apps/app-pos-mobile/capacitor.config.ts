import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Envoltorio Capacitor de la caja (appPos en Android).
 * Empaqueta la salida de `nx build app-pos`; no tiene código Angular propio.
 * El appId es provisional hasta definir el dominio de la marca.
 */
const config: CapacitorConfig = {
  appId: 'co.mtpos.pos',
  appName: 'POS',
  webDir: '../../dist/apps/app-pos/browser',
};

export default config;
