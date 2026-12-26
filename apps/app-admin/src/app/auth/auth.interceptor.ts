import {
  HttpErrorResponse,
  type HttpInterceptorFn,
  type HttpRequest,
} from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { catchError, from, switchMap, throwError } from 'rxjs';
import { AUTH_API, AuthService } from './auth.service';

/**
 * Pone `Authorization: Bearer` en las llamadas al API (GraphQL y demás). Si
 * el servidor responde 401 (token vencido), refresca una vez y repite; si no
 * se puede, manda a ingresar. Las rutas de `/api/auth` no llevan token: van
 * con la cookie.
 */
export const authInterceptor: HttpInterceptorFn = (req, next) => {
  if (!req.url.startsWith('/api/') || req.url.startsWith(`${AUTH_API}/`)) {
    return next(req);
  }
  const auth = inject(AuthService);
  const router = inject(Router);
  const withToken = (request: HttpRequest<unknown>, token: string | null) =>
    token
      ? request.clone({ setHeaders: { Authorization: `Bearer ${token}` } })
      : request;

  return next(withToken(req, auth.accessToken())).pipe(
    catchError((error: unknown) => {
      if (!(error instanceof HttpErrorResponse) || error.status !== 401) {
        return throwError(() => error);
      }
      return from(auth.refresh()).pipe(
        catchError((refreshError: unknown) => {
          auth.clear();
          void router.navigateByUrl(auth.signInPath);
          return throwError(() => refreshError);
        }),
        switchMap(() => next(withToken(req, auth.accessToken()))),
      );
    }),
  );
};
