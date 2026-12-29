import { Route } from '@angular/router';
import { PAIRING_PATH, PairingPage } from './pages/pairing/pairing-page';
import { PRINT_QUEUE_PATH } from './pages/print-queue/print-queue-indicator';

/** Pantalla de impresoras. Se carga aparte: trae la plantilla del tiquete. */
export const PRINTERS_PATH = 'impresoras';

/** Pantalla para abrir el cajón sin una venta. */
export const CASH_DRAWER_PATH = 'cajon';

export const appRoutes: Route[] = [
  {
    path: PAIRING_PATH,
    component: PairingPage,
    title: $localize`:Título de pestaña@@pos.pairing.tabTitle:Emparejar caja`,
  },
  {
    path: PRINTERS_PATH,
    loadComponent: () =>
      import('./pages/printers/printers-page').then((m) => m.PrintersPage),
    title: $localize`:Título de pestaña@@pos.printers.tabTitle:Impresoras`,
  },
  {
    path: CASH_DRAWER_PATH,
    loadComponent: () =>
      import('./pages/cash-drawer/cash-drawer-page').then(
        (m) => m.CashDrawerPage,
      ),
    title: $localize`:Título de pestaña@@pos.drawer.tabTitle:Abrir el cajón`,
  },
  {
    path: PRINT_QUEUE_PATH,
    loadComponent: () =>
      import('./pages/print-queue/print-queue-page').then(
        (m) => m.PrintQueuePage,
      ),
    title: $localize`:Título de pestaña@@pos.printQueue.tabTitle:Impresiones`,
  },
];
