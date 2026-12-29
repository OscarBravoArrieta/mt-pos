/**
 * Apertura del cajón sin venta en el escritorio: une el PIN de la caja, el
 * registro local y la impresora (docs/specs/hardware.md §6).
 */
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import {
  CASH_DRAWER_IPC,
  CashDrawer,
  type CashDrawerPort,
  type DrawerRequest,
  type DrawerResult,
  type HardwarePort,
} from '@mt-pos/pos-hardware';
import { listPosUsers, recordDrawerOpening } from '@mt-pos/pos-feature-sale';
import type { LocalDatabase } from '@mt-pos/pos-sync';
import { authorizeWithPin } from './pin-authorization';

export function createDesktopCashDrawer(
  db: LocalDatabase,
  hardware: HardwarePort,
): CashDrawerPort {
  return new CashDrawer({
    hardware,
    listUsers: () => listPosUsers(db),
    authorize: (userId, pin) =>
      authorizeWithPin(db, {
        supervisorId: userId,
        pin,
        action: 'create',
        subject: 'CashMovement',
        // El cajero solo registra movimientos como él mismo.
        fields: { userId },
      }),
    record: (opening) =>
      recordDrawerOpening(db, { now: () => new Date() }, opening),
    onError: (error) => console.error('[cajón]', error),
  });
}

export function registerCashDrawerIpc(
  ipcMain: Pick<IpcMain, 'handle'>,
  /** `null` si la base local no abrió: sin registro no se abre el cajón. */
  drawer: CashDrawerPort | null,
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean,
): void {
  const handle = (
    channel: string,
    run: (
      drawer: CashDrawerPort,
      request: unknown,
    ) => Promise<DrawerResult<unknown>>,
  ) =>
    ipcMain.handle(channel, async (event, request: unknown) => {
      if (!isTrustedSender(event)) throw new Error('Remitente no autorizado');
      if (!drawer) return { ok: false, failure: 'STORAGE' } as const;
      return run(drawer, request);
    });
  handle(CASH_DRAWER_IPC.users, (d) => d.users());
  // `CashDrawer` comprueba los tipos en tiempo de ejecución.
  handle(CASH_DRAWER_IPC.open, (d, request) =>
    d.open(request as DrawerRequest),
  );
}
