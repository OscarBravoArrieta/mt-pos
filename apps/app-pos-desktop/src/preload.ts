/**
 * Preload de la ventana de la caja (sandbox: solo `contextBridge` e
 * `ipcRenderer`). Expone el puente de `HardwarePort` sin direcciones ni
 * puertos: la interfaz pide imprimir en una impresora por su id y el proceso
 * principal decide cómo llegar a ella (regla 11).
 *
 * También expone el puente de sync: estado y emparejamiento, sin secretos,
 * tokens ni la URL del servidor.
 */
import { contextBridge, ipcRenderer } from 'electron';
import {
  HARDWARE_BRIDGE_KEY,
  HARDWARE_IPC,
  type HardwareBridge,
  PRINT_QUEUE_BRIDGE_KEY,
  PRINT_QUEUE_IPC,
  type PrintQueueBridge,
} from '@mt-pos/pos-hardware';
import { SYNC_BRIDGE_KEY, SYNC_IPC, type SyncBridge } from '@mt-pos/pos-sync';

const bridge: HardwareBridge = {
  listPrinters: () => ipcRenderer.invoke(HARDWARE_IPC.listPrinters),
  print: (printerId, bytes) =>
    ipcRenderer.invoke(HARDWARE_IPC.print, printerId, bytes),
};

contextBridge.exposeInMainWorld(HARDWARE_BRIDGE_KEY, bridge);

const printQueue: PrintQueueBridge = {
  enqueue: (job) => ipcRenderer.invoke(PRINT_QUEUE_IPC.enqueue, job),
  list: () => ipcRenderer.invoke(PRINT_QUEUE_IPC.list),
  retry: (jobId) => ipcRenderer.invoke(PRINT_QUEUE_IPC.retry, jobId),
  dismiss: (jobId) => ipcRenderer.invoke(PRINT_QUEUE_IPC.dismiss, jobId),
};

contextBridge.exposeInMainWorld(PRINT_QUEUE_BRIDGE_KEY, printQueue);

const sync: SyncBridge = {
  status: () => ipcRenderer.invoke(SYNC_IPC.status),
  pair: (code) => ipcRenderer.invoke(SYNC_IPC.pair, code),
};

contextBridge.exposeInMainWorld(SYNC_BRIDGE_KEY, sync);
