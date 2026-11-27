import {
  ApplicationConfig,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRouter } from '@angular/router';
import { provideSidebarMenu } from '@mt-pos/shared-tailadmin';
import { ADMIN_MENU } from './app.menu';
import { appRoutes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(appRoutes),
    provideSidebarMenu(ADMIN_MENU),
    // La sesión del header (provideUserSession) se conecta cuando exista la
    // autenticación contra app-backend; mientras tanto el header muestra «Ingresar».
  ],
};
