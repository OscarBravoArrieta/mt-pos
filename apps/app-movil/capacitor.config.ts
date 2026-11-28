import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Capacitor de app-movil (cliente final, fase 3).
 * La plataforma Android se agrega cuando arranque la fase 3.
 * El appId es provisional hasta definir el dominio de la marca.
 */
const config: CapacitorConfig = {
  appId: 'co.mtpos.tienda',
  appName: 'Tienda',
  webDir: '../../dist/apps/app-movil/browser',
};

export default config;
