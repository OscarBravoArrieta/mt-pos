/**
 * Canales IPC del sync. Como el hardware: el proceso principal valida el
 * remitente y cada argumento; a la interfaz solo cruzan el estado y el
 * resultado del emparejamiento, sin secretos, tokens ni direcciones.
 */
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import {
  type PairingResult,
  SYNC_IPC,
  type SyncStatus,
} from '@mt-pos/pos-sync';

/** Lo que el proceso principal ofrece; sin base local o sin servidor, un sustituto. */
export interface DesktopSyncService {
  status(): Promise<SyncStatus>;
  pair(code: unknown): Promise<PairingResult>;
}

export function registerSyncIpc(
  ipcMain: Pick<IpcMain, 'handle'>,
  sync: DesktopSyncService,
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean,
): void {
  ipcMain.handle(SYNC_IPC.status, async (event) => {
    if (!isTrustedSender(event)) throw new Error('Remitente no autorizado');
    return sync.status();
  });
  ipcMain.handle(SYNC_IPC.pair, async (event, code: unknown) => {
    if (!isTrustedSender(event)) throw new Error('Remitente no autorizado');
    try {
      return await sync.pair(code);
    } catch (error) {
      // El detalle queda en el registro del proceso principal.
      console.error('[sync] emparejamiento', error);
      return { ok: false, failure: 'SERVER' } satisfies PairingResult;
    }
  });
}

/** Servicio cuando la caja no puede sincronizar (`local-db` o `not-configured`). */
export function unavailableSync(
  problem: 'local-db' | 'not-configured',
): DesktopSyncService {
  return {
    status: async () => ({
      paired: false,
      enrolled: false,
      ready: false,
      terminalId: null,
      pending: 0,
      needsReview: 0,
      lastSyncAt: null,
      online: false,
      problem,
    }),
    pair: async () => ({ ok: false, failure: 'UNAVAILABLE' }),
  };
}
