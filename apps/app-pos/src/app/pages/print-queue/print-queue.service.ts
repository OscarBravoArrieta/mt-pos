import {
  computed,
  DestroyRef,
  DOCUMENT,
  inject,
  Injectable,
  InjectionToken,
  signal,
} from '@angular/core';
// Solo tipos: este servicio va en el paquete inicial, por el aviso, y
// `pos-hardware` trae la plantilla del tiquete.
import type {
  BridgeResult,
  HardwareBridge,
  PrinterInfo,
  PrintJobInfo,
  PrintQueueBridge,
} from '@mt-pos/pos-hardware';

export interface PrintBridges {
  readonly queue: PrintQueueBridge;
  readonly hardware: Pick<HardwareBridge, 'listPrinters'>;
}

/**
 * Puentes que el preload de Electron deja en `window`
 * (`PRINT_QUEUE_BRIDGE_KEY` y `HARDWARE_BRIDGE_KEY`); `null` en el navegador.
 */
export const PRINT_BRIDGES = new InjectionToken<PrintBridges | null>(
  'PRINT_BRIDGES',
  {
    providedIn: 'root',
    factory: () => {
      const view = inject(DOCUMENT).defaultView as
        | (Window & {
            mtPosPrintQueue?: PrintQueueBridge;
            mtPosHardware?: HardwareBridge;
          })
        | null;
      const queue = view?.mtPosPrintQueue;
      const hardware = view?.mtPosHardware;
      return queue && hardware ? { queue, hardware } : null;
    },
  },
);

/** Cada cuánto se consulta la cola al proceso principal. No usa la red. */
export const PRINT_QUEUE_POLL_MS = 5_000;

/** Intentos fallidos antes de avisar: un tropiezo corto se arregla solo. */
const ATTEMPTS_BEFORE_NOTICE = 3;

/** Lo que no ha salido de la cola de impresión (docs/specs/hardware.md §4). */
@Injectable({ providedIn: 'root' })
export class PrintQueueService {
  private readonly bridges = inject(PRINT_BRIDGES);
  private readonly jobs = signal<readonly PrintJobInfo[]>([]);
  private readonly printers = signal<readonly PrinterInfo[]>([]);
  /** Última consulta pedida: una respuesta vieja no pisa a una nueva. */
  private latest = 0;

  /** `false` fuera de la caja de escritorio. */
  readonly available = this.bridges !== null;
  readonly loaded = signal(false);
  /** La última consulta falló; se conserva lo que ya se veía. */
  readonly unreadable = signal(false);
  readonly failed = computed(() =>
    this.jobs().filter((job) => job.status === 'FAILED'),
  );
  readonly pending = computed(() =>
    this.jobs().filter((job) => job.status === 'PENDING'),
  );
  /** Impresora que lleva varios intentos sin responder. */
  readonly stuckPrinter = computed(() => {
    const job = this.pending().find(
      (j) => j.errorKind !== null && j.attempts >= ATTEMPTS_BEFORE_NOTICE,
    );
    return job ? this.printerName(job.printerId) : null;
  });

  constructor() {
    if (!this.bridges) return;
    void this.refresh();
    const timer = setInterval(() => void this.refresh(), PRINT_QUEUE_POLL_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  /** Nombre de la impresora, o `null` si ya no está configurada. */
  printerName(id: string): string | null {
    return this.printers().find((p) => p.id === id)?.name ?? null;
  }

  async refresh(): Promise<void> {
    if (!this.bridges) return;
    const request = ++this.latest;
    try {
      const [jobs, printers] = await Promise.all([
        this.bridges.queue.list(),
        this.bridges.hardware.listPrinters(),
      ]);
      if (request !== this.latest) return;
      this.jobs.set(unwrap(jobs));
      this.printers.set(unwrap(printers));
      this.unreadable.set(false);
      this.loaded.set(true);
    } catch {
      if (request === this.latest) this.unreadable.set(true);
    }
  }

  /** Lanza si la caja no pudo guardar el cambio. */
  async retry(jobId: string): Promise<void> {
    await this.act((queue) => queue.retry(jobId));
  }

  async dismiss(jobId: string): Promise<void> {
    await this.act((queue) => queue.dismiss(jobId));
  }

  /** Un `false` (ya no estaba fallido) no es error: la lista lo muestra. */
  private async act(
    run: (queue: PrintQueueBridge) => Promise<BridgeResult<boolean>>,
  ): Promise<void> {
    if (!this.bridges) return;
    try {
      unwrap(await run(this.bridges.queue));
    } finally {
      await this.refresh();
    }
  }
}

function unwrap<T>(result: BridgeResult<T>): T {
  if (result.ok) return result.value;
  throw new Error(result.message);
}
