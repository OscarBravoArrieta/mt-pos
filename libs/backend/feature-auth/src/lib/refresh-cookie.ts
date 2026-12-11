import type { CookieOptions } from 'express';

/**
 * Cookie del refresh token de app-admin (docs/arquitectura.md §5):
 *
 * - `httpOnly`: JavaScript no la lee; un XSS no se lleva la sesión.
 * - `secure`: solo por HTTPS (los navegadores la aceptan en
 *   `http://localhost` para desarrollo).
 * - `sameSite: strict`: no viaja en peticiones iniciadas por otro sitio.
 * - `path: /api/auth`: no viaja en GraphQL ni en el resto del API.
 * - Con «mantener la sesión», `maxAge` hasta el vencimiento; si no, cookie de
 *   sesión que el navegador borra al cerrarse (el servidor además limita a 12 h).
 */
export const REFRESH_COOKIE = 'mtpos_refresh';
export const REFRESH_COOKIE_PATH = '/api/auth';

const BASE: CookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: 'strict',
  path: REFRESH_COOKIE_PATH,
};

export function refreshCookieOptions(
  refresh: { readonly expiresAt: Date; readonly persistent: boolean },
  now: Date,
): CookieOptions {
  return refresh.persistent
    ? {
        ...BASE,
        maxAge: Math.max(0, refresh.expiresAt.getTime() - now.getTime()),
      }
    : { ...BASE };
}

/** Para `clearCookie`: mismos atributos, sin vencimiento. */
export function clearRefreshCookieOptions(): CookieOptions {
  return { ...BASE };
}
