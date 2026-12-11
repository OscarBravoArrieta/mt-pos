import { inject } from '@angular/core';
import { type CanActivateFn, Router } from '@angular/router';
import { AuthService } from './auth.service';

/** Ruta de elección de comercio (persona con varios comercios). */
export const CHOOSE_TENANT_PATH = '/ingresar/comercio';

/**
 * Exige sesión con comercio elegido. Al abrir la app intenta recuperarla con
 * la cookie; si no hay, manda a ingresar y recuerda a dónde iba.
 */
export const authGuard: CanActivateFn = async (_route, state) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  const session = await auth.restore();
  if (session?.status === 'signed-in') return true;
  if (session?.status === 'choose-tenant') {
    return router.parseUrl(CHOOSE_TENANT_PATH);
  }
  return router.createUrlTree([auth.signInPath], {
    queryParams: state.url && state.url !== '/' ? { volver: state.url } : {},
  });
};

/** Solo deja volver a rutas internas (evita redirecciones abiertas). */
export function safeReturnUrl(value: string | null | undefined): string {
  return value && value.startsWith('/') && !value.startsWith('//')
    ? value
    : '/';
}
