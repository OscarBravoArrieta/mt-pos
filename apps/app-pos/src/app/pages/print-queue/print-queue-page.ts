import { Component, inject, signal } from '@angular/core';
import {
  printFailureMessage,
  printJobTime,
  printJobTitle,
} from './print-queue-messages';
import { PrintQueueService } from './print-queue.service';

const PRIMARY =
  'rounded bg-accent px-3 py-2 text-sm font-semibold text-on-accent disabled:opacity-60';
const SECONDARY =
  'rounded border border-border bg-surface px-3 py-2 text-sm font-semibold disabled:opacity-60';

/**
 * Lo que no ha salido de la impresora (docs/specs/hardware.md §4). Sin PIN: lo
 * resuelve el cajero. Quitar un trabajo no toca la venta.
 */
@Component({
  selector: 'pos-print-queue-page',
  template: `
    <main class="mx-auto flex min-h-screen max-w-2xl flex-col gap-6 p-6 pt-16">
      <h1 class="text-2xl font-semibold" i18n="Título@@pos.printQueue.title">
        Impresiones
      </h1>

      @if (!queue.available) {
        <p i18n="Sin puente@@pos.printQueue.browser">
          Las impresiones se revisan desde la caja instalada en el equipo.
        </p>
      } @else {
        <div aria-live="polite">
          @if (actionFailed()) {
            <p
              role="alert"
              class="rounded border border-border p-3"
              i18n="Error@@pos.printQueue.actionFailed"
            >
              No se pudo guardar el cambio. Intente otra vez.
            </p>
          } @else if (queue.unreadable()) {
            <p
              role="alert"
              class="rounded border border-border p-3"
              i18n="Error@@pos.printQueue.unreadable"
            >
              No se pudieron leer las impresiones. Si sigue así, llame a
              soporte.
            </p>
          }
        </div>

        @if (queue.failed().length) {
          <section class="flex flex-col gap-3">
            <h2 class="font-semibold" i18n="Grupo@@pos.printQueue.review">
              Por revisar
            </h2>
            <ul class="flex flex-col gap-3">
              @for (job of queue.failed(); track job.id) {
                <li
                  class="flex flex-col gap-3 rounded border border-border bg-surface-raised p-4"
                >
                  <div>
                    <h3 class="font-semibold">{{ title(job) }}</h3>
                    <p class="text-sm">
                      {{ time(job.createdAt) }}
                      @if (queue.printerName(job.printerId); as name) {
                        · {{ name }}
                      }
                    </p>
                    <p class="mt-2">
                      {{ reason(job, queue.printerName(job.printerId)) }}
                    </p>
                  </div>
                  <div class="flex flex-wrap gap-2">
                    @if (discarding() === job.id) {
                      <button
                        type="button"
                        [class]="secondary"
                        [disabled]="busy()"
                        (click)="dismiss(job.id)"
                        i18n="Botón@@pos.printQueue.confirmDiscard"
                      >
                        Sí, no imprimirlo
                      </button>
                      <button
                        type="button"
                        [class]="secondary"
                        (click)="discarding.set(null)"
                        i18n="Botón@@pos.printQueue.keep"
                      >
                        Conservar
                      </button>
                    } @else {
                      @if (job.errorKind === 'uncertain') {
                        <button
                          type="button"
                          [class]="primary"
                          [disabled]="busy()"
                          (click)="dismiss(job.id)"
                          i18n="Botón@@pos.printQueue.cameOut"
                        >
                          Sí salió
                        </button>
                      }
                      @if (queue.printerName(job.printerId)) {
                        <button
                          type="button"
                          [class]="
                            job.errorKind === 'uncertain' ? secondary : primary
                          "
                          [disabled]="busy()"
                          (click)="retry(job.id)"
                        >
                          @if (job.errorKind === 'uncertain') {
                            <ng-container i18n="Botón@@pos.printQueue.again"
                              >Imprimir otra vez</ng-container
                            >
                          } @else {
                            <ng-container i18n="Botón@@pos.printQueue.print"
                              >Imprimir</ng-container
                            >
                          }
                        </button>
                      }
                      @if (job.errorKind !== 'uncertain') {
                        <button
                          type="button"
                          [class]="secondary"
                          [disabled]="busy()"
                          (click)="discarding.set(job.id)"
                          i18n="Botón@@pos.printQueue.discard"
                        >
                          Descartar
                        </button>
                      }
                    }
                  </div>
                  @if (discarding() === job.id) {
                    <p class="text-sm" i18n="Aviso@@pos.printQueue.saleKept">
                      Solo se quita la impresión. La venta queda registrada.
                    </p>
                  }
                </li>
              }
            </ul>
          </section>
        }

        @if (queue.pending().length) {
          <section class="flex flex-col gap-3">
            <h2 class="font-semibold" i18n="Grupo@@pos.printQueue.waiting">
              En espera
            </h2>
            <p class="text-sm" i18n="Ayuda@@pos.printQueue.waitingHelp">
              Salen solos cuando la impresora responda.
            </p>
            <ul class="flex flex-col gap-3">
              @for (job of queue.pending(); track job.id) {
                <li class="rounded border border-border p-4">
                  <h3 class="font-semibold">{{ title(job) }}</h3>
                  <p class="text-sm">
                    {{ time(job.createdAt) }}
                    @if (queue.printerName(job.printerId); as name) {
                      · {{ name }}
                    }
                    @if (job.errorKind) {
                      ·
                      <span i18n="Estado@@pos.printQueue.notAnswering"
                        >La impresora no responde</span
                      >
                    }
                  </p>
                </li>
              }
            </ul>
          </section>
        }

        @if (
          queue.loaded() && !queue.failed().length && !queue.pending().length
        ) {
          <p i18n="Lista vacía@@pos.printQueue.empty">
            No hay impresiones pendientes.
          </p>
        }
      }
    </main>
  `,
})
export class PrintQueuePage {
  protected readonly queue = inject(PrintQueueService);

  protected readonly primary = PRIMARY;
  protected readonly secondary = SECONDARY;
  protected readonly title = printJobTitle;
  protected readonly time = printJobTime;
  protected readonly reason = printFailureMessage;

  protected readonly busy = signal(false);
  protected readonly actionFailed = signal(false);
  /** Trabajo cuyo descarte espera confirmación. */
  protected readonly discarding = signal<string | null>(null);

  constructor() {
    void this.queue.refresh();
  }

  protected retry(id: string): Promise<void> {
    return this.run(() => this.queue.retry(id));
  }

  protected dismiss(id: string): Promise<void> {
    return this.run(() => this.queue.dismiss(id));
  }

  /** Una acción a la vez: un doble toque no imprime dos veces. */
  private async run(action: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.actionFailed.set(false);
    try {
      await action();
      this.discarding.set(null);
    } catch {
      this.actionFailed.set(true);
    } finally {
      this.busy.set(false);
    }
  }
}
