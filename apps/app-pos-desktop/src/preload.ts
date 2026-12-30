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
  CASH_DRAWER_BRIDGE_KEY,
  CASH_DRAWER_IPC,
  type CashDrawerPort,
  HARDWARE_BRIDGE_KEY,
  HARDWARE_IPC,
  type HardwareBridge,
  PRINT_QUEUE_BRIDGE_KEY,
  PRINT_QUEUE_IPC,
  type PrintQueueBridge,
  PRINTER_ADMIN_BRIDGE_KEY,
  PRINTER_ADMIN_IPC,
  type PrinterAdminPort,
} from '@mt-pos/pos-hardware';
import {
  SHIFT_BRIDGE_KEY,
  SHIFT_IPC,
  type ShiftPort,
} from '@mt-pos/pos-feature-sale/bridge';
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

const printerAdmin: PrinterAdminPort = {
  users: () => ipcRenderer.invoke(PRINTER_ADMIN_IPC.users),
  unlock: (userId, pin) =>
    ipcRenderer.invoke(PRINTER_ADMIN_IPC.unlock, userId, pin),
  save: (session, draft) =>
    ipcRenderer.invoke(PRINTER_ADMIN_IPC.save, session, draft),
  remove: (session, printerId) =>
    ipcRenderer.invoke(PRINTER_ADMIN_IPC.remove, session, printerId),
  openDrawer: (session, printerId) =>
    ipcRenderer.invoke(PRINTER_ADMIN_IPC.openDrawer, session, printerId),
  lock: (session) => ipcRenderer.invoke(PRINTER_ADMIN_IPC.lock, session),
};

contextBridge.exposeInMainWorld(PRINTER_ADMIN_BRIDGE_KEY, printerAdmin);

const cashDrawer: CashDrawerPort = {
  users: () => ipcRenderer.invoke(CASH_DRAWER_IPC.users),
  open: (request) => ipcRenderer.invoke(CASH_DRAWER_IPC.open, request),
};

contextBridge.exposeInMainWorld(CASH_DRAWER_BRIDGE_KEY, cashDrawer);

const shift: ShiftPort = {
  state: () => ipcRenderer.invoke(SHIFT_IPC.state),
  open: (request) => ipcRenderer.invoke(SHIFT_IPC.open, request),
  close: (request) => ipcRenderer.invoke(SHIFT_IPC.close, request),
  move: (request) => ipcRenderer.invoke(SHIFT_IPC.move, request),
};

contextBridge.exposeInMainWorld(SHIFT_BRIDGE_KEY, shift);

const sync: SyncBridge = {
  status: () => ipcRenderer.invoke(SYNC_IPC.status),
  pair: (code) => ipcRenderer.invoke(SYNC_IPC.pair, code),
};

contextBridge.exposeInMainWorld(SYNC_BRIDGE_KEY, sync);
