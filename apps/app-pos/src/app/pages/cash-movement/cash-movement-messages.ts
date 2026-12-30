import type {
  CashMovementReason,
  CashMovementType,
} from '@mt-pos/shared-contracts';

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
