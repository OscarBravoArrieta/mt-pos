/**
 * Turnos de caja en Android: deja en `window` el mismo puente que el preload
 * de Electron. La base abre después de Angular; cada pedido la espera.
 */
import type { MobileRuntime } from '@mt-pos/pos-mobile-runtime';
import {
  createShiftDesk,
  SHIFT_BRIDGE_KEY,
  type ShiftPort,
  type ShiftResult,
} from '@mt-pos/pos-feature-sale';

export function exposeShiftBridge(runtime: Pick<MobileRuntime, 'db'>): void {
  const desk = runtime.db.then(
    (db) =>
      db &&
      createShiftDesk(db, { now: () => new Date() }, (error) =>
        console.error('[turnos]', error),
      ),
  );
  const run = async <T>(
    work: (desk: ShiftPort) => Promise<ShiftResult<T>>,
  ): Promise<ShiftResult<T>> => {
    const ready = await desk;
    return ready ? work(ready) : { ok: false, failure: 'STORAGE' };
  };
  const bridge: ShiftPort = {
    state: () => run((d) => d.state()),
    open: (request) => run((d) => d.open(request)),
    close: (request) => run((d) => d.close(request)),
    move: (request) => run((d) => d.move(request)),
  };
  (window as Window & { [SHIFT_BRIDGE_KEY]?: ShiftPort })[SHIFT_BRIDGE_KEY] =
    bridge;
}
