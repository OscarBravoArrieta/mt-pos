import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { syncStatusMessage } from './sync-messages';
import { SyncStatusService } from './sync-status.service';
import { PAIRING_PATH } from '../pages/pairing/pairing-page';

/** Franja de aviso cuando la sync tiene un problema que el cajero debe ver. */
@Component({
  selector: 'pos-sync-indicator',
  imports: [RouterLink],
  template: `
    @if (message(); as text) {
      <div
        role="status"
        class="flex flex-wrap items-center gap-3 border-b border-border bg-surface-raised px-4 py-2 pr-16 text-sm text-on-surface"
      >
        <span>{{ text }}</span>
        @if (sync.needsPairing()) {
          <a
            [routerLink]="['/', pairingPath]"
            class="font-semibold text-accent underline"
            i18n="Enlace a emparejar@@pos.sync.pairLink"
            >Emparejar caja</a
          >
        }
      </div>
    }
  `,
})
export class SyncIndicator {
  protected readonly sync = inject(SyncStatusService);
  protected readonly pairingPath = PAIRING_PATH;
  protected readonly message = computed(() => {
    const status = this.sync.status();
    return status ? syncStatusMessage(status) : null;
  });
}
