import type { ShiftFailure } from '@mt-pos/pos-feature-sale/bridge';

/** Mensaje cuando el turno no se abrió o no se cerró. */
export function shiftFailureMessage(
  failure: ShiftFailure,
  lockedUntil?: string,
): string {
  switch (failure) {
    case 'WRONG_PIN':
      return $localize`:Error de turnos@@pos.shift.wrongPin:El PIN no es correcto.`;
    case 'LOCKED': {
      const time = lockedUntil
        ? new Date(lockedUntil).toLocaleTimeString('es-CO', {
            hour: 'numeric',
            minute: '2-digit',
          })
        : '';
      return $localize`:Error de turnos@@pos.shift.locked:Usuario bloqueado por intentos fallidos. Intente después de las ${time}:time:.`;
    }
    case 'UNKNOWN_USER':
    case 'NO_PIN':
      return $localize`:Error de turnos@@pos.shift.unknownUser:Elija un usuario que tenga PIN en esta caja.`;
    case 'NOT_ALLOWED':
      return $localize`:Error de turnos@@pos.shift.notAllowed:Este usuario no puede hacerlo. Un turno lo cierra quien lo abrió, un supervisor o el administrador.`;
    case 'UNAVAILABLE':
      return $localize`:Error de turnos@@pos.shift.unavailable:Esta caja todavía no maneja turnos. Conéctela a internet para que se actualice con el servidor.`;
    case 'ALREADY_OPEN':
      return $localize`:Error de turnos@@pos.shift.alreadyOpen:Ya hay un turno abierto en esta caja.`;
    case 'NOT_OPEN':
      return $localize`:Error de turnos@@pos.shift.notOpen:Ese turno ya se cerró.`;
    case 'INVALID_AMOUNT':
      return $localize`:Error de turnos@@pos.shift.invalidAmount:Revise los valores. Escríbalos en pesos, por ejemplo 100.000.`;
    case 'INVALID_COUNTS':
      return $localize`:Error de turnos@@pos.shift.invalidCounts:Los medios de pago cambiaron. Revise el conteo e intente otra vez.`;
    case 'INVALID_NOTES':
      return $localize`:Error de turnos@@pos.shift.invalidNotes:La nota es muy larga.`;
    case 'NO_CASH_METHOD':
      return $localize`:Error de turnos@@pos.shift.noCash:Esta caja no recibe efectivo. Abra el turno con base 0.`;
    case 'STORAGE':
      return $localize`:Error de turnos@@pos.shift.storage:No se pudo leer o guardar el turno. Llame a soporte.`;
  }
}
