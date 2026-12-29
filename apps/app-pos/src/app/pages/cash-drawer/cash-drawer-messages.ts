import type { DrawerFailure, DrawerUserReason } from '@mt-pos/pos-hardware';
import { printerAdminMessage } from '../printers/printer-messages';

/** Motivos en el orden de la lista. */
export const DRAWER_USER_REASONS: readonly DrawerUserReason[] = [
  'GIVE_CHANGE',
  'FIX_CHANGE',
  'COUNT_CASH',
  'OTHER',
];

export function drawerReasonLabel(reason: DrawerUserReason): string {
  switch (reason) {
    case 'GIVE_CHANGE':
      return $localize`:Motivo@@pos.drawer.giveChange:Dar cambio`;
    case 'FIX_CHANGE':
      return $localize`:Motivo@@pos.drawer.fixChange:Corregir un vuelto`;
    case 'COUNT_CASH':
      return $localize`:Motivo@@pos.drawer.countCash:Contar el efectivo`;
    case 'OTHER':
      return $localize`:Motivo@@pos.drawer.other:Otro`;
  }
}

/** Mensaje cuando el cajón no se abrió, o no se sabe si abrió. */
export function drawerFailureMessage(
  failure: DrawerFailure,
  lockedUntil?: string,
): string {
  switch (failure) {
    case 'NOT_ALLOWED':
      return $localize`:Error del cajón@@pos.drawer.notAllowed:Este usuario no puede abrir el cajón. Pídaselo a un supervisor o al administrador.`;
    case 'INVALID_REASON':
      return $localize`:Error del cajón@@pos.drawer.invalidReason:Elija el motivo. Si es otro, escríbalo.`;
    case 'NO_DRAWER':
      return $localize`:Error del cajón@@pos.drawer.gone:Esa impresora ya no tiene un cajón configurado.`;
    case 'PRINTER':
      return $localize`:Error del cajón@@pos.drawer.printer:La apertura quedó registrada, pero la impresora no respondió. Revise que esté prendida. Si el cajón no abrió, intente otra vez.`;
    case 'STORAGE':
      return $localize`:Error del cajón@@pos.drawer.storage:No se pudo registrar la apertura y el cajón no se abrió. Llame a soporte.`;
    default:
      // PIN y usuario: los mismos mensajes que en Impresoras.
      return printerAdminMessage(failure, lockedUntil);
  }
}
