import { Route } from '@angular/router';
import { PAIRING_PATH, PairingPage } from './pages/pairing/pairing-page';
import { PRINT_QUEUE_PATH } from './pages/print-queue/print-queue-indicator';

/** Pantalla de impresoras. Se carga aparte: trae la plantilla del tiquete. */
export const PRINTERS_PATH = 'impresoras';

/** Pantalla para abrir el cajón sin una venta. */
export const CASH_DRAWER_PATH = 'cajon';

/** Pantalla para abrir y cerrar el turno de caja. */
export const SHIFT_PATH = 'turno';

/** Pantalla de entradas y salidas de efectivo. */
export const CASH_MOVEMENT_PATH = 'efectivo';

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
    path: SHIFT_PATH,
    loadComponent: () =>
      import('./pages/shift/shift-page').then((m) => m.ShiftPage),
    title: $localize`:Título de pestaña@@pos.shift.tabTitle:Turno de caja`,
  },
  {
    path: CASH_MOVEMENT_PATH,
    loadComponent: () =>
      import('./pages/cash-movement/cash-movement-page').then(
        (m) => m.CashMovementPage,
      ),
    title: $localize`:Título de pestaña@@pos.cash.tabTitle:Entradas y salidas`,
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
