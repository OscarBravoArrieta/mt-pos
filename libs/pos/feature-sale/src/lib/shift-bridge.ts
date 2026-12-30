/**
 * Lo que la pantalla de turnos usa del envoltorio nativo (docs/specs/
 * turnos.md). Solo tipos y nombres: lo importan Angular y el preload de
 * Electron sin arrastrar la lógica de venta.
 */
import type {
  CashMovementReason,
  CashMovementType,
} from '@mt-pos/shared-contracts';

export type ShiftFailure =
  | 'UNKNOWN_USER'
  | 'NO_PIN'
  | 'WRONG_PIN'
  | 'LOCKED'
  | 'NOT_ALLOWED'
  /** Sin enrolar, o el servidor aún no anuncia que entiende los turnos. */
  | 'UNAVAILABLE'
  | 'ALREADY_OPEN'
  /** El turno que se quiso cerrar ya no está abierto. */
  | 'NOT_OPEN'
  | 'INVALID_AMOUNT'
  /** Falta contar un medio de pago, o sobra uno. */
  | 'INVALID_COUNTS'
  | 'INVALID_NOTES'
  /** El dueño ya no puede entrar y lo cierra otro cajero: falta la nota. */
  | 'NOTES_REQUIRED'
  /** La caja no puede abrir turno: base incompleta o vieja, o reloj mal. */
  | 'INITIAL_PULL_PENDING'
  | 'STALE_LOCAL_DATA'
  | 'CLOCK_NOT_VERIFIED'
  | 'CLOCK_SKEW'
  /** Hay base de efectivo pero la caja no tiene un medio de pago en efectivo. */
  | 'NO_CASH_METHOD'
  /** El turno abierto es de otro cajero. */
  | 'SHIFT_OF_ANOTHER_CASHIER'
  /** Motivo que no es de ese tipo, o falta la nota. */
  | 'INVALID_MOVEMENT'
  /** Ese `movementId` ya se guardó con otros datos. */
  | 'ALREADY_RECORDED'
  /** La base local falló: nada cambió. */
  | 'STORAGE';

export type ShiftResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly failure: ShiftFailure;
      /** Con `LOCKED`: hasta cuándo (ISO 8601). */
      readonly lockedUntil?: string;
    };

export interface ShiftUser {
  readonly id: string;
  readonly name: string;
}

export interface ShiftMethod {
  readonly id: string;
  readonly name: string;
  readonly isCash: boolean;
}

export interface OpenShiftView {
  readonly id: string;
  readonly openedByName: string;
  readonly openedAt: string;
  readonly openingCash: string;
  /** Medios de pago que hay que contar para cerrar. */
  readonly methods: readonly ShiftMethod[];
}

/**
 * Lo que ve la pantalla antes de cerrar. No trae lo vendido ni lo esperado:
 * el conteo es a ciegas.
 */
export interface ShiftState {
  /** `false`: la caja aún no maneja turnos y vende sin ellos. */
  readonly enabled: boolean;
  readonly users: readonly ShiftUser[];
  readonly shift: OpenShiftView | null;
}

export interface OpenShiftRequest {
  readonly userId: string;
  readonly pin: string;
  /** Decimal como texto, p. ej. `100000`. */
  readonly openingCash: string;
}

export interface ShiftCountInput {
  readonly paymentMethodId: string;
  /** Decimal como texto. */
  readonly counted: string;
  /** Billetes y monedas, valor → cantidad; su suma es `counted`. */
  readonly denominations?: Readonly<Record<string, number>> | null;
}

export interface CloseShiftRequest {
  readonly shiftId: string;
  readonly userId: string;
  readonly pin: string;
  readonly counts: readonly ShiftCountInput[];
  readonly notes?: string | null;
}

export interface ClosedShiftLine {
  readonly paymentMethodId: string;
  readonly name: string;
  readonly expected: string;
  readonly counted: string;
  readonly difference: string;
}

export interface ClosedShift {
  readonly shiftId: string;
  readonly closedAt: string;
  /** Totales de entradas y salidas de efectivo del turno. */
  readonly cashIn: string;
  readonly cashOut: string;
  readonly lines: readonly ClosedShiftLine[];
}

export interface CashMovementRequest {
  /** UUIDv7 generado antes de enviar: un reintento no lo duplica (regla 3). */
  readonly movementId: string;
  readonly shiftId: string;
  readonly userId: string;
  readonly pin: string;
  readonly type: CashMovementType;
  /** Decimal como texto, mayor que 0. */
  readonly amount: string;
  readonly reason: CashMovementReason;
  readonly note?: string | null;
}

/**
 * El movimiento quedó guardado; `drawer` dice qué pasó con el cajón. `failed`
 * también si no respondió a tiempo.
 */
export interface CashMovementSaved {
  readonly drawer: 'opened' | 'none' | 'failed';
}

/** Los fallos esperados llegan como resultado, no como excepción. */
export interface ShiftPort {
  state(): Promise<ShiftResult<ShiftState>>;
  open(request: OpenShiftRequest): Promise<ShiftResult<null>>;
  close(request: CloseShiftRequest): Promise<ShiftResult<ClosedShift>>;
  /** Entrada o salida de efectivo del turno abierto. */
  move(request: CashMovementRequest): Promise<ShiftResult<CashMovementSaved>>;
}

export const SHIFT_BRIDGE_KEY = 'mtPosShift';

/** Canales IPC de Electron. */
export const SHIFT_IPC = {
  state: 'shift:state',
  open: 'shift:open',
  close: 'shift:close',
  move: 'shift:move',
} as const;
