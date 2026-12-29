import { DOCUMENT, inject, InjectionToken } from '@angular/core';
import {
  createBridgeHardwarePort,
  HARDWARE_BRIDGE_KEY,
  type HardwareBridge,
  type HardwarePort,
  PRINTER_ADMIN_BRIDGE_KEY,
  type PrinterAdminPort,
} from '@mt-pos/pos-hardware';

/** Lee un puente que el envoltorio dejó en `window`; `null` en el navegador. */
export const fromWindow = <T>(key: string): T | null => {
  const view = inject(DOCUMENT).defaultView as
    (Window & Record<string, unknown>) | null;
  return (view?.[key] as T | undefined) ?? null;
};

export const HARDWARE = new InjectionToken<HardwarePort | null>('HARDWARE', {
  providedIn: 'root',
  factory: () => {
    const bridge = fromWindow<HardwareBridge>(HARDWARE_BRIDGE_KEY);
    return bridge && createBridgeHardwarePort(bridge);
  },
});

export const PRINTER_ADMIN = new InjectionToken<PrinterAdminPort | null>(
  'PRINTER_ADMIN',
  {
    providedIn: 'root',
    factory: () => fromWindow<PrinterAdminPort>(PRINTER_ADMIN_BRIDGE_KEY),
  },
);
