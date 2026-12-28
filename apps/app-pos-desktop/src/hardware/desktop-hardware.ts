/**
 * `HardwarePort` del escritorio, en el proceso principal de Electron. Tiene la
 * configuración de las impresoras (con direcciones) y los transportes; la
 * interfaz solo ve id, nombre y perfil.
 */
import {
  type HardwarePort,
  type PrinterConfig,
  type PrinterConnection,
  PrinterError,
  type PrinterInfo,
  type PrinterTransport,
} from '@mt-pos/pos-hardware';

export interface DesktopHardwareOptions {
  readonly printers?: readonly PrinterConfig[];
  readonly transports: Partial<
    Record<PrinterConnection['kind'], PrinterTransport>
  >;
  readonly timeoutMs?: number;
}

export class DesktopHardware implements HardwarePort {
  private printers: ReadonlyMap<string, PrinterConfig> = new Map();
  /** Un trabajo a la vez por impresora: dos tiquetes no se mezclan. */
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(private readonly options: DesktopHardwareOptions) {
    this.setPrinters(options.printers ?? []);
  }

  /** Cambia las impresoras en caliente. Un envío en curso termina igual. */
  setPrinters(printers: readonly PrinterConfig[]): void {
    this.printers = new Map(printers.map((p) => [p.id, p]));
  }

  async listPrinters(): Promise<readonly PrinterInfo[]> {
    return [...this.printers.values()].map(
      ({ id, name, profile, receipt, opensDrawer }) => ({
        id,
        name,
        profile,
        receipt,
        opensDrawer,
      }),
    );
  }

  print(printerId: string, bytes: Uint8Array): Promise<void> {
    const printer = this.printers.get(printerId);
    if (!printer) {
      return Promise.reject(
        new PrinterError('invalid', `Impresora desconocida: ${printerId}`),
      );
    }
    const transport = this.options.transports[printer.connection.kind];
    if (!transport) {
      return Promise.reject(
        new PrinterError(
          'unsupported',
          `El escritorio aún no imprime por ${printer.connection.kind}`,
        ),
      );
    }
    const previous = this.queues.get(printerId) ?? Promise.resolve();
    const job = previous
      .catch(() => undefined)
      .then(() =>
        transport.send(printer.connection, bytes, {
          timeoutMs: this.options.timeoutMs ?? 10_000,
        }),
      );
    this.queues.set(printerId, job);
    return job;
  }
}
