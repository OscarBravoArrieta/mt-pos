import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PrintQueueService } from './print-queue.service';

/** Ruta de la pantalla de la cola de impresión. */
export const PRINT_QUEUE_PATH = 'impresion';

/** Franja de aviso cuando un tiquete necesita al cajero. */
@Component({
  selector: 'pos-print-queue-indicator',
  imports: [RouterLink],
  template: `
    @if (message(); as text) {
      <div
        role="status"
        class="flex flex-wrap items-center gap-3 border-b border-border bg-surface-raised px-4 py-2 pr-16 text-sm text-on-surface"
      >
        <span>{{ text }}</span>
        <a
          [routerLink]="['/', path]"
          class="font-semibold text-accent underline"
          i18n="Enlace a la cola@@pos.printQueue.link"
          >Ver impresiones</a
        >
      </div>
    }
  `,
})
export class PrintQueueIndicator {
  private readonly queue = inject(PrintQueueService);
  protected readonly path = PRINT_QUEUE_PATH;
  protected readonly message = computed(() => {
    const failed = this.queue.failed().length;
    if (failed === 1) {
      return $localize`:Aviso de impresión@@pos.printQueue.oneFailed:1 tiquete por revisar.`;
    }
    if (failed > 1) {
      return $localize`:Aviso de impresión@@pos.printQueue.someFailed:${failed}:count: tiquetes por revisar.`;
    }
    const printer = this.queue.stuckPrinter();
    return printer
      ? $localize`:Aviso de impresión@@pos.printQueue.stuck:La impresora ${printer}:printer: no responde. Se sigue intentando.`
      : null;
  });
}
