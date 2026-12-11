import { Component, inject, signal } from '@angular/core';
import { normalizePairingInput } from '@mt-pos/pos-sync';
import { pairingFailureMessage } from '../../sync/sync-messages';
import { SyncStatusService } from '../../sync/sync-status.service';

export const PAIRING_PATH = 'emparejar';

/**
 * Emparejamiento de la caja con el código de un solo uso que genera la
 * administración. El código no se guarda ni se registra: viaja al proceso
 * principal, que lo canjea por la credencial del dispositivo.
 */
@Component({
  selector: 'pos-pairing-page',
  template: `
    <main
      class="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 p-6"
    >
      <h1 class="text-2xl font-semibold" i18n="Título@@pos.pairing.title">
        Emparejar esta caja
      </h1>

      @if (!sync.available) {
        <p i18n="Sin puente@@pos.pairing.browser">
          El emparejamiento se hace desde la caja instalada en el equipo.
        </p>
      } @else if (pairedTerminal(); as terminal) {
        <p role="status" i18n="Éxito@@pos.pairing.done">
          Caja emparejada. Terminal
          {{
            terminal  // i18n(ph="terminal")
          }}.
        </p>
      } @else {
        @if (sync.status()?.terminalId && !sync.needsPairing()) {
          <p i18n="Ya emparejada@@pos.pairing.already">
            Esta caja ya está emparejada. Solo use un código nuevo si se lo pide
            soporte.
          </p>
        }
        <form class="flex flex-col gap-3" (submit)="onSubmit($event)">
          <label for="pairing-code" i18n="Etiqueta@@pos.pairing.label">
            Código de emparejamiento
          </label>
          <input
            id="pairing-code"
            name="code"
            class="rounded border border-border bg-surface px-3 py-2 font-mono text-xl uppercase tracking-widest"
            autocomplete="off"
            autocapitalize="characters"
            spellcheck="false"
            maxlength="32"
            placeholder="XXXX-XXXX"
            [value]="code()"
            (input)="onInput($event)"
          />
          @if (error(); as text) {
            <p role="alert" class="text-sm">{{ text }}</p>
          }
          <button
            type="submit"
            class="rounded bg-accent px-4 py-2 font-semibold text-on-accent disabled:opacity-60"
            [disabled]="submitting()"
            i18n="Botón@@pos.pairing.submit"
          >
            Emparejar
          </button>
        </form>
      }
    </main>
  `,
})
export class PairingPage {
  protected readonly sync = inject(SyncStatusService);
  protected readonly code = signal('');
  protected readonly submitting = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly pairedTerminal = signal<string | null>(null);

  protected onInput(event: Event): void {
    this.code.set((event.target as HTMLInputElement).value);
  }

  protected async onSubmit(event: Event): Promise<void> {
    event.preventDefault();
    if (this.submitting()) return;
    this.error.set(null);
    const code = normalizePairingInput(this.code());
    if (!code) {
      this.error.set(pairingFailureMessage('INVALID_FORMAT'));
      return;
    }
    this.submitting.set(true);
    try {
      const result = await this.sync.pair(code);
      if (result.ok) {
        this.code.set('');
        this.pairedTerminal.set(result.terminalId);
      } else {
        this.error.set(pairingFailureMessage(result.failure));
      }
    } catch {
      this.error.set(pairingFailureMessage('SERVER'));
    } finally {
      this.submitting.set(false);
    }
  }
}
