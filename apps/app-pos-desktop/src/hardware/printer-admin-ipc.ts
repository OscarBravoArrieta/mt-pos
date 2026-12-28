/**
 * Canales IPC para configurar impresoras. El PIN y las direcciones solo cruzan
 * con la ventana de la caja; los argumentos los valida `PrinterAdmin`.
 */
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import {
  PRINTER_ADMIN_IPC,
  type PrinterAdminPort,
  type PrinterAdminResult,
  type PrinterDraft,
} from '@mt-pos/pos-hardware';

export function registerPrinterAdminIpc(
  ipcMain: Pick<IpcMain, 'handle'>,
  /** `null` si la base local no abrió. */
  admin: PrinterAdminPort | null,
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean,
): void {
  const handle = (
    channel: string,
    run: (
      admin: PrinterAdminPort,
      a: unknown,
      b: unknown,
    ) => Promise<PrinterAdminResult<unknown>>,
  ) =>
    ipcMain.handle(channel, async (event, a: unknown, b: unknown) => {
      if (!isTrustedSender(event)) throw new Error('Remitente no autorizado');
      if (!admin) return { ok: false, failure: 'STORAGE' } as const;
      return run(admin, a, b);
    });
  // `PrinterAdmin` comprueba los tipos en tiempo de ejecución.
  handle(PRINTER_ADMIN_IPC.users, (p) => p.users());
  handle(PRINTER_ADMIN_IPC.unlock, (p, userId, pin) =>
    p.unlock(userId as string, pin as string),
  );
  handle(PRINTER_ADMIN_IPC.save, (p, session, draft) =>
    p.save(session as string, draft as PrinterDraft),
  );
  handle(PRINTER_ADMIN_IPC.remove, (p, session, id) =>
    p.remove(session as string, id as string),
  );
  handle(PRINTER_ADMIN_IPC.openDrawer, (p, session, id) =>
    p.openDrawer(session as string, id as string),
  );
  handle(PRINTER_ADMIN_IPC.lock, (p, session) => p.lock(session as string));
}
