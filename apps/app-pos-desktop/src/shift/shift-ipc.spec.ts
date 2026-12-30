import type { IpcMainInvokeEvent } from 'electron';
import { SHIFT_IPC, type ShiftPort } from '@mt-pos/pos-feature-sale';
import { registerShiftIpc } from './shift-ipc';

type Handler = (event: IpcMainInvokeEvent, request?: unknown) => unknown;

function setup(desk: ShiftPort | null) {
  const handlers = new Map<string, Handler>();
  const trusted = {} as IpcMainInvokeEvent;
  registerShiftIpc(
    { handle: (channel: string, h: Handler) => void handlers.set(channel, h) },
    desk,
    (event) => event === trusted,
  );
  const invoke = async (
    channel: string,
    request?: unknown,
    event: IpcMainInvokeEvent = trusted,
  ) => handlers.get(channel)?.(event, request);
  return { handlers, invoke };
}

describe('registerShiftIpc', () => {
  it('pasa cada pedido a su operación, solo desde la ventana de la caja', async () => {
    const calls: unknown[] = [];
    const record = (name: string) => async (request?: unknown) => {
      calls.push([name, request]);
      return { ok: true, value: null } as never;
    };
    const { invoke } = setup({
      state: record('state'),
      open: record('open'),
      close: record('close'),
      move: record('move'),
    });
    await invoke(SHIFT_IPC.state);
    await invoke(SHIFT_IPC.open, 1);
    await invoke(SHIFT_IPC.close, 2);
    await invoke(SHIFT_IPC.move, 3);
    expect(calls).toEqual([
      ['state', undefined],
      ['open', 1],
      ['close', 2],
      ['move', 3],
    ]);
    await expect(
      invoke(SHIFT_IPC.move, 4, {} as IpcMainInvokeEvent),
    ).rejects.toThrow('no autorizado');
    expect(calls).toHaveLength(4);
  });

  it('sin base local responde STORAGE', async () => {
    const { invoke } = setup(null);
    await expect(invoke(SHIFT_IPC.state)).resolves.toEqual({
      ok: false,
      failure: 'STORAGE',
    });
  });
});
