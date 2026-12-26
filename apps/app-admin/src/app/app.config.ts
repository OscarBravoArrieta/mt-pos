import {
  ApplicationConfig,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import {
  provideHttpClient,
  withFetch,
  withInterceptors,
} from '@angular/common/http';
import { provideRouter } from '@angular/router';
import { provideSidebarMenu, TA_USER_SESSION } from '@mt-pos/shared-tailadmin';
import { authInterceptor } from './auth/auth.interceptor';
import { AuthService } from './auth/auth.service';
import { ADMIN_MENU } from './app.menu';
import { appRoutes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(appRoutes),
    provideSidebarMenu(ADMIN_MENU),
    // API en /api (en desarrollo, proxy de Angular a app-backend: proxy.conf.json).
    provideHttpClient(withFetch(), withInterceptors([authInterceptor])),
    // El header de TailAdmin muestra la persona y cierra la sesión.
    { provide: TA_USER_SESSION, useExisting: AuthService },
  ],
};
