/** Puente de la cola de impresión entre la interfaz y el envoltorio nativo. */
import { type BridgeResult, unwrapBridgeResult } from './hardware-bridge';
import type { NewPrintJob, PrintJobInfo, PrintQueuePort } from './print-queue';

/** Lo que el preload de Electron expone en `window` con `contextBridge`. */
export interface PrintQueueBridge {
  enqueue(job: NewPrintJob): Promise<BridgeResult<string>>;
  list(): Promise<BridgeResult<readonly PrintJobInfo[]>>;
  retry(jobId: string): Promise<BridgeResult<boolean>>;
  dismiss(jobId: string): Promise<BridgeResult<boolean>>;
}

/** Nombre de la propiedad de `window` donde el preload deja el puente. */
export const PRINT_QUEUE_BRIDGE_KEY = 'mtPosPrintQueue';

/** Canales IPC de Electron. */
export const PRINT_QUEUE_IPC = {
  enqueue: 'print-queue:enqueue',
  list: 'print-queue:list',
  retry: 'print-queue:retry',
  dismiss: 'print-queue:dismiss',
} as const;

/** `PrintQueuePort` para la interfaz, sobre el puente del envoltorio. */
export function createBridgePrintQueuePort(
  bridge: PrintQueueBridge,
): PrintQueuePort {
  return {
    enqueue: async (job) => unwrapBridgeResult(await bridge.enqueue(job)),
    list: async () => unwrapBridgeResult(await bridge.list()),
    retry: async (id) => unwrapBridgeResult(await bridge.retry(id)),
    dismiss: async (id) => unwrapBridgeResult(await bridge.dismiss(id)),
  };
}
