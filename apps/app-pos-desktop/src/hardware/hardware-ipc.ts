/**
 * Canales IPC del hardware. El proceso principal no confía en el renderer:
 * valida el remitente y cada argumento antes de tocar un dispositivo.
 */
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import {
  assertPrintable,
  type BridgeResult,
  HARDWARE_IPC,
  type HardwarePort,
  MAX_PRINT_BYTES,
  PrinterError,
  toBridgeError,
} from '@mt-pos/pos-hardware';

/** Solo las ventanas de la caja pasan, y los errores cruzan sin detalle. */
export function createHardwareGuard(
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean,
) {
  return async <T>(
    event: IpcMainInvokeEvent,
    run: () => Promise<T>,
  ): Promise<BridgeResult<T>> => {
    try {
      if (!isTrustedSender(event)) {
        throw new PrinterError('invalid', 'Remitente no autorizado');
      }
      return { ok: true, value: await run() };
    } catch (error) {
      // El detalle (host, puerto, código) queda en el registro del proceso
      // principal; a la interfaz solo cruza el tipo y un mensaje genérico.
      console.error('[hardware]', error);
      return toBridgeError(error);
    }
  };
}

export function registerHardwareIpc(
  ipcMain: Pick<IpcMain, 'handle'>,
  hardware: HardwarePort,
  /** Solo las ventanas de la caja pueden imprimir. */
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean,
): void {
  const guard = createHardwareGuard(isTrustedSender);

  ipcMain.handle(HARDWARE_IPC.listPrinters, (event) =>
    guard(event, () => hardware.listPrinters()),
  );

  ipcMain.handle(
    HARDWARE_IPC.print,
    (event, printerId: unknown, bytes: unknown) =>
      guard(event, async () => {
        if (typeof printerId !== 'string' || !printerId) {
          throw new PrinterError('invalid', 'printerId inválido');
        }
        if (!(bytes instanceof Uint8Array)) {
          throw new PrinterError(
            'invalid',
            'El trabajo de impresión no son bytes',
          );
        }
        if (bytes.byteLength === 0) {
          throw new PrinterError(
            'invalid',
            'El trabajo de impresión está vacío',
          );
        }
        if (bytes.byteLength > MAX_PRINT_BYTES) {
          throw new PrinterError(
            'invalid',
            'El trabajo de impresión es demasiado grande',
          );
        }
        // El cajón se abre por su propio canal, con registro.
        assertPrintable(bytes);
        await hardware.print(printerId, bytes);
        return null;
      }),
  );
}
