/**
 * Preload de la ventana de la caja (sandbox: solo `contextBridge` e
 * `ipcRenderer`). Expone el puente de `HardwarePort` sin direcciones ni
 * puertos: la interfaz pide imprimir en una impresora por su id y el proceso
 * principal decide cómo llegar a ella (regla 11).
 */
import { contextBridge, ipcRenderer } from 'electron';
import {
  HARDWARE_BRIDGE_KEY,
  HARDWARE_IPC,
  type HardwareBridge,
} from '@mt-pos/pos-hardware';

const bridge: HardwareBridge = {
  listPrinters: () => ipcRenderer.invoke(HARDWARE_IPC.listPrinters),
  print: (printerId, bytes) =>
    ipcRenderer.invoke(HARDWARE_IPC.print, printerId, bytes),
};

contextBridge.exposeInMainWorld(HARDWARE_BRIDGE_KEY, bridge);
