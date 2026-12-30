import type { SyncEventDraft } from '../sync-event';

export const CASH_MOVEMENT_RECORDED = 'CashMovementRecorded' as const;

/**
 * Motivos de una entrada o una salida de efectivo. Se pueden agregar, nunca
 * renombrar. `CORRECTION`: anula o ajusta un movimiento mal registrado.
 */
export const CASH_MOVEMENT_REASONS = {
  CASH_IN: ['ADD_CHANGE', 'CORRECTION', 'OTHER'],
  CASH_OUT: [
    'SUPPLIER_PAYMENT',
    'EXPENSE',
    'WITHDRAWAL',
    'CORRECTION',
    'OTHER',
  ],
} as const;
export type CashMovementType = keyof typeof CASH_MOVEMENT_REASONS;
export type CashMovementReason =
  (typeof CASH_MOVEMENT_REASONS)[CashMovementType][number];

/** Motivos que se explican solos; los demás exigen `note`. */
const WITHOUT_NOTE: readonly CashMovementReason[] = [
  'ADD_CHANGE',
  'WITHDRAWAL',
];
export function cashMovementNeedsNote(reason: CashMovementReason): boolean {
  return !WITHOUT_NOTE.includes(reason);
}

/** Largo máximo de `CashMovementRecordedPayload.note`. */
export const CASH_MOVEMENT_NOTE_MAX_LENGTH = 200;

/**
 * Entró o salió efectivo del turno sin una venta (docs/specs/turnos.md §3).
 * Hecho inmutable: se corrige con el movimiento contrario (regla 2).
 */
export type CashMovementRecordedPayload = {
  readonly movementId: string;
  readonly shiftId: string;
  /** Quien puso su PIN. */
  readonly userId: string;
  readonly type: CashMovementType;
  /** Decimal como texto, siempre mayor que 0: el signo lo da `type`. */
  readonly amount: string;
  readonly reason: CashMovementReason;
  readonly note: string | null;
};

export type CashMovementRecordedEvent = SyncEventDraft<
  typeof CASH_MOVEMENT_RECORDED,
  CashMovementRecordedPayload
>;
