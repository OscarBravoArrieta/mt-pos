/**
 * Canales IPC de la cola de impresión. Mismas reglas que el hardware: se
 * valida el remitente y cada argumento, y a la interfaz no cruzan direcciones.
 */
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import {
  assertPrintable,
  assertPrintJob,
  type NewPrintJob,
  PRINT_QUEUE_IPC,
  PrinterError,
  type PrintQueuePort,
} from '@mt-pos/pos-hardware';
import { createHardwareGuard } from './hardware-ipc';

export function registerPrintQueueIpc(
  ipcMain: Pick<IpcMain, 'handle'>,
  /** `null` si la base local no abrió: tampoco hay ventas que imprimir. */
  queue: PrintQueuePort | null,
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean,
): void {
  const guard = createHardwareGuard(isTrustedSender);
  /** Un fallo de la base no es un fallo de la impresora. */
  const stored = async <T>(
    run: (queue: PrintQueuePort) => Promise<T>,
  ): Promise<T> => {
    if (!queue) throw new PrinterError('storage', 'La base local no abrió');
    try {
      return await run(queue);
    } catch (error) {
      if (error instanceof PrinterError) throw error;
      throw new PrinterError(
        'storage',
        error instanceof Error ? error.message : String(error),
      );
    }
  };
  const jobId = (value: unknown): string => {
    if (typeof value !== 'string' || !value) {
      throw new PrinterError('invalid', 'Trabajo de impresión inválido');
    }
    return value;
  };

  ipcMain.handle(PRINT_QUEUE_IPC.enqueue, (event, job: unknown) =>
    guard(event, async () => {
      assertPrintJob(job as NewPrintJob);
      assertPrintable((job as NewPrintJob).bytes);
      return stored((q) => q.enqueue(job as NewPrintJob));
    }),
  );
  ipcMain.handle(PRINT_QUEUE_IPC.list, (event) =>
    guard(event, () => stored((q) => q.list())),
  );
  ipcMain.handle(PRINT_QUEUE_IPC.retry, (event, id: unknown) =>
    guard(event, async () => {
      const job = jobId(id);
      return stored((q) => q.retry(job));
    }),
  );
  ipcMain.handle(PRINT_QUEUE_IPC.dismiss, (event, id: unknown) =>
    guard(event, async () => {
      const job = jobId(id);
      return stored((q) => q.dismiss(job));
    }),
  );
}
