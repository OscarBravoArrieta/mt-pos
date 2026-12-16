/**
 * URL del servidor de la caja Android. Va fija en cada build (environment de
 * app-pos, configuración `mobile`); la interfaz nunca la ve.
 *
 * Solo HTTPS, salvo en desarrollo: `localhost` (el equipo, con `adb reverse`).
 * `10.0.2.2` no sirve: en los emuladores recientes la app sale por wifi, donde
 * esa dirección es el router virtual. El permiso de tráfico sin
 * cifrar existe solo en el APK de depuración y solo para esas direcciones
 * (apps/app-pos-mobile/android/app/src/debug).
 */
const DEV_HOSTS = new Set(['localhost', '127.0.0.1']);

export class MobileBackendConfigError extends Error {
  override readonly name = 'MobileBackendConfigError';
}

export function validateMobileBackendUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new MobileBackendConfigError('La URL del servidor no es válida');
  }
  const dev = DEV_HOSTS.has(url.hostname) && url.protocol === 'http:';
  if (url.protocol !== 'https:' && !dev) {
    throw new MobileBackendConfigError(
      'La URL del servidor debe ser HTTPS (HTTP solo hacia el equipo de desarrollo)',
    );
  }
  if (url.username || url.password) {
    throw new MobileBackendConfigError(
      'La URL del servidor no lleva credenciales',
    );
  }
  return url;
}
