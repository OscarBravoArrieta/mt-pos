import type {
  CashMovementReason,
  CashMovementType,
} from '@mt-pos/shared-contracts';
import type { ShiftFailure } from '@mt-pos/pos-feature-sale/bridge';
import { shiftFailureMessage } from '../shift/shift-messages';

export function movementReasonLabel(reason: CashMovementReason): string {
  switch (reason) {
    case 'ADD_CHANGE':
      return $localize`:Motivo@@pos.cash.addChange:Sencillo para dar cambio`;
    case 'SUPPLIER_PAYMENT':
      return $localize`:Motivo@@pos.cash.supplier:Pago a proveedor`;
    case 'EXPENSE':
      return $localize`:Motivo@@pos.cash.expense:Gasto`;
    case 'WITHDRAWAL':
      return $localize`:Motivo@@pos.cash.withdrawal:Retiro de efectivo`;
    case 'CORRECTION':
      return $localize`:Motivo@@pos.cash.correction:Corrección de un movimiento`;
    case 'OTHER':
      return $localize`:Motivo@@pos.cash.other:Otro`;
  }
}

/** Por qué no quedó registrado. Lo demás se dice igual que en el turno. */
export function movementFailureMessage(
  failure: ShiftFailure,
  lockedUntil?: string,
): string {
  switch (failure) {
    case 'NO_CASH_METHOD':
      return $localize`:Error al registrar efectivo@@pos.cash.noCash:Este turno se abrió sin un medio de pago en efectivo: no admite entradas ni salidas.`;
    case 'STORAGE':
      return $localize`:Error al registrar efectivo@@pos.cash.storage:No se pudo confirmar si quedó registrado. Intente otra vez con los mismos datos: no se duplica. Si sigue fallando, llame a soporte.`;
    default:
      return shiftFailureMessage(failure, lockedUntil);
  }
}

export function movementTypeMissingMessage(): string {
  return $localize`:Error al registrar efectivo@@pos.cash.typeMissing:Elija si es una entrada o una salida.`;
}

/** Confirmación: qué se guardó y qué pasó con el cajón. */
export function movementSavedMessage(
  type: CashMovementType,
  amount: string,
  drawer: 'opened' | 'none' | 'failed',
): string {
  const saved =
    type === 'CASH_IN'
      ? $localize`:Confirmación@@pos.cash.savedIn:Entrada de ${amount}:amount: registrada.`
      : $localize`:Confirmación@@pos.cash.savedOut:Salida de ${amount}:amount: registrada.`;
  if (drawer !== 'failed') return saved;
  const failed = $localize`:Aviso del cajón@@pos.cash.drawerFailed:El cajón no respondió. No la registre otra vez: ábralo desde «Abrir cajón».`;
  return `${saved} ${failed}`;
}
