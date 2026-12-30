import { Component, DOCUMENT, effect, inject } from '@angular/core';
import { Router, RouterLink, RouterOutlet } from '@angular/router';
import { ThemeToggle } from '@mt-pos/shared-ui';
import {
  CASH_DRAWER_PATH,
  CASH_MOVEMENT_PATH,
  PRINTERS_PATH,
  SHIFT_PATH,
} from './app.routes';
import { PAIRING_PATH } from './pages/pairing/pairing-page';
import { PrintQueueIndicator } from './pages/print-queue/print-queue-indicator';
import { SyncIndicator } from './sync/sync-indicator';
import { SyncStatusService } from './sync/sync-status.service';

/** Shell raíz de app-pos. Las pantallas llegan como rutas desde libs/. */
@Component({
  imports: [
    RouterLink,
    RouterOutlet,
    ThemeToggle,
    SyncIndicator,
    PrintQueueIndicator,
  ],
  selector: 'pos-root',
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  private readonly router = inject(Router);
  private readonly sync = inject(SyncStatusService);
  private redirected = false;

  protected readonly printersPath = PRINTERS_PATH;
  protected readonly cashDrawerPath = CASH_DRAWER_PATH;
  protected readonly shiftPath = SHIFT_PATH;
  protected readonly cashMovementPath = CASH_MOVEMENT_PATH;
  /**
   * Solo la caja de escritorio tiene impresoras y cajón por ahora. Se mira la
   * propiedad (`PRINTER_ADMIN_BRIDGE_KEY`) sin importar `pos-hardware`, que
   * iría en el paquete inicial.
   */
  protected readonly hasPrinters =
    'mtPosPrinterAdmin' in (inject(DOCUMENT).defaultView ?? {});

  /** Escritorio y Android; no el navegador. Sin importar la librería. */
  protected readonly hasShifts =
    'mtPosShift' in (inject(DOCUMENT).defaultView ?? {});

  constructor() {
    // Una caja que nunca se emparejó va directo a la pantalla del código, una
    // sola vez. Si el servidor la rechazó después, solo se muestra el aviso:
    // la caja sigue vendiendo y guardando en el outbox.
    effect(() => {
      if (this.redirected || this.sync.status()?.problem !== 'not-paired') {
        return;
      }
      this.redirected = true;
      void this.router.navigate(['/', PAIRING_PATH]);
    });
  }
}
