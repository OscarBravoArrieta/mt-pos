/** Turnos de caja en el escritorio: el puente de docs/specs/turnos.md por IPC. */
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import {
  SHIFT_IPC,
  type CashMovementRequest,
  type CloseShiftRequest,
  type OpenShiftRequest,
  type ShiftPort,
  type ShiftResult,
} from '@mt-pos/pos-feature-sale';

export function registerShiftIpc(
  ipcMain: Pick<IpcMain, 'handle'>,
  /** `null` si la base local no abrió. */
  desk: ShiftPort | null,
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean,
): void {
  const handle = (
    channel: string,
    run: (desk: ShiftPort, request: unknown) => Promise<ShiftResult<unknown>>,
  ) =>
    ipcMain.handle(channel, async (event, request: unknown) => {
      if (!isTrustedSender(event)) throw new Error('Remitente no autorizado');
      if (!desk) return { ok: false, failure: 'STORAGE' } as const;
      return run(desk, request);
    });
  handle(SHIFT_IPC.state, (d) => d.state());
  // `createShiftDesk` comprueba los tipos en tiempo de ejecución.
  handle(SHIFT_IPC.open, (d, request) => d.open(request as OpenShiftRequest));
  handle(SHIFT_IPC.close, (d, request) =>
    d.close(request as CloseShiftRequest),
  );
  handle(SHIFT_IPC.move, (d, request) =>
    d.move(request as CashMovementRequest),
  );
}
