import type { IpcMainInvokeEvent } from 'electron';
import { SYNC_IPC, type SyncStatus } from '@mt-pos/pos-sync';
import {
  type DesktopSyncService,
  registerSyncIpc,
  unavailableSync,
} from './sync-ipc';

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;

function setup(service: DesktopSyncService) {
  const handlers = new Map<string, Handler>();
  const trusted = { sender: 'confiable' } as unknown as IpcMainInvokeEvent;
  const stranger = { sender: 'extraño' } as unknown as IpcMainInvokeEvent;
  registerSyncIpc(
    {
      handle: (channel: string, handler: Handler) =>
        void handlers.set(channel, handler),
    },
    service,
    (event) => event === trusted,
  );
  const invoke = (
    channel: string,
    event: IpcMainInvokeEvent,
    ...args: unknown[]
  ) => Promise.resolve().then(() => handlers.get(channel)?.(event, ...args));
  return { handlers, trusted, stranger, invoke };
}

const status: SyncStatus = {
  paired: true,
  enrolled: true,
  ready: true,
  terminalId: 'T-1',
  pending: 2,
  needsReview: 0,
  lastSyncAt: null,
  online: true,
  problem: null,
};

describe('registerSyncIpc', () => {
  it('registra los dos canales', () => {
    const { handlers } = setup(unavailableSync('local-db'));
    expect([...handlers.keys()].sort()).toEqual(
      [SYNC_IPC.pair, SYNC_IPC.status].sort(),
    );
  });

  it('responde el estado solo a la ventana confiable', async () => {
    const { invoke, trusted, stranger } = setup({
      status: async () => status,
      pair: async () => ({ ok: true, terminalId: 'T-1' }),
    });

    await expect(invoke(SYNC_IPC.status, trusted)).resolves.toEqual(status);
    await expect(invoke(SYNC_IPC.status, stranger)).rejects.toThrow(
      'Remitente no autorizado',
    );
  });

  it('no deja emparejar a un remitente desconocido', async () => {
    const pair = vi.fn(async () => ({ ok: true as const, terminalId: 'T-1' }));
    const { invoke, stranger } = setup({ status: async () => status, pair });

    await expect(
      invoke(SYNC_IPC.pair, stranger, 'ABCD-2345'),
    ).rejects.toThrow();
    expect(pair).not.toHaveBeenCalled();
  });

  it('pasa el código y convierte un error inesperado en SERVER', async () => {
    const errors = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const pair = vi
      .fn<DesktopSyncService['pair']>()
      .mockResolvedValueOnce({ ok: true, terminalId: 'T-1' })
      .mockRejectedValueOnce(new Error('falla interna'));
    const { invoke, trusted } = setup({ status: async () => status, pair });

    await expect(invoke(SYNC_IPC.pair, trusted, 'ABCD-2345')).resolves.toEqual({
      ok: true,
      terminalId: 'T-1',
    });
    expect(pair).toHaveBeenCalledWith('ABCD-2345');
    await expect(invoke(SYNC_IPC.pair, trusted, 'ABCD-2345')).resolves.toEqual({
      ok: false,
      failure: 'SERVER',
    });
    errors.mockRestore();
  });
});

describe('unavailableSync', () => {
  it('informa el problema y no empareja', async () => {
    const service = unavailableSync('not-configured');
    await expect(service.status()).resolves.toMatchObject({
      paired: false,
      problem: 'not-configured',
      pending: 0,
    });
    await expect(service.pair('ABCD-2345')).resolves.toEqual({
      ok: false,
      failure: 'UNAVAILABLE',
    });
  });
});
