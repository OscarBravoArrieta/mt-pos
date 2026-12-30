import { InjectionToken } from '@angular/core';
import {
  SHIFT_BRIDGE_KEY,
  type ShiftPort,
} from '@mt-pos/pos-feature-sale/bridge';
import { fromWindow } from '../printers/printer-bridges';

/** Puente de turnos y movimientos de efectivo; `null` en el navegador. */
export const SHIFT = new InjectionToken<ShiftPort | null>('SHIFT', {
  providedIn: 'root',
  factory: () => fromWindow<ShiftPort>(SHIFT_BRIDGE_KEY),
});
