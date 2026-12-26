import { Component, effect, inject } from '@angular/core';
import { Router, RouterOutlet } from '@angular/router';
import { ThemeToggle } from '@mt-pos/shared-ui';
import { PAIRING_PATH } from './pages/pairing/pairing-page';
import { SyncIndicator } from './sync/sync-indicator';
import { SyncStatusService } from './sync/sync-status.service';

/** Shell raíz de app-pos. Las pantallas llegan como rutas desde libs/. */
@Component({
  imports: [RouterOutlet, ThemeToggle, SyncIndicator],
  selector: 'pos-root',
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  private readonly router = inject(Router);
  private readonly sync = inject(SyncStatusService);
  private redirected = false;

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
