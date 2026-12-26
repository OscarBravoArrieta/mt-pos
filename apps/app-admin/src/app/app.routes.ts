import { Route } from '@angular/router';
import { Error404Component, TaLayoutComponent } from '@mt-pos/shared-tailadmin';
import { authGuard } from './auth/auth.guard';

export const appRoutes: Route[] = [
  {
    path: '',
    component: TaLayoutComponent,
    canActivate: [authGuard],
    children: [
      {
        path: '',
        title: $localize`:Título de la pestaña@@admin.title.home:Inicio · MT Administración`,
        loadComponent: () =>
          import('./pages/home/home-page').then((m) => m.HomePage),
      },
      {
        path: 'mi-pin',
        title: $localize`:Título de la pestaña@@admin.title.myPin:Mi PIN de caja · MT Administración`,
        loadComponent: () =>
          import('./pages/my-pin/my-pin-page').then((m) => m.MyPinPage),
      },
    ],
  },
  {
    path: 'ingresar',
    title: $localize`:Título de la pestaña@@admin.title.signIn:Ingresar · MT Administración`,
    loadComponent: () =>
      import('./pages/sign-in/sign-in-page').then((m) => m.SignInPage),
  },
  {
    path: 'ingresar/comercio',
    title: $localize`:Título de la pestaña@@admin.title.chooseTenant:Elegir comercio · MT Administración`,
    loadComponent: () =>
      import('./pages/choose-tenant/choose-tenant-page').then(
        (m) => m.ChooseTenantPage,
      ),
  },
  {
    path: 'activar',
    title: $localize`:Título de la pestaña@@admin.title.activate:Activar cuenta · MT Administración`,
    loadComponent: () =>
      import('./pages/activate/activate-page').then((m) => m.ActivatePage),
  },
  {
    path: '**',
    title: $localize`:Título de la pestaña@@admin.title.notFound:Página no encontrada · MT Administración`,
    component: Error404Component,
  },
];
