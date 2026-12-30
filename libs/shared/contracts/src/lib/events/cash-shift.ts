import type { SyncEventDraft } from '../sync-event';

/**
 * Turnos de caja (docs/specs/turnos.md). El agregado es `CashShift` y su id,
 * `shiftId`. La hora de apertura y de cierre es `occurredAt` del evento.
 */
export const SHIFT_OPENED = 'ShiftOpened' as const;
export const SHIFT_CLOSED = 'ShiftClosed' as const;

/** Largo máximo de `ShiftClosedPayload.notes`. */
export const SHIFT_NOTES_MAX_LENGTH = 500;

/** Se abrió el turno. Una caja tiene un solo turno abierto a la vez. */
export type ShiftOpenedPayload = {
  readonly shiftId: string;
  /** Dueño del turno: quien puso su PIN. */
  readonly openedBy: string;
  /** Base de efectivo, decimal como texto. */
  readonly openingCash: string;
};

/** Arqueo de un medio de pago: lo esperado lo calcula la caja al cerrar. */
export type ShiftClosedCount = {
  readonly id: string;
  readonly paymentMethodId: string;
  readonly expected: string;
  readonly counted: string;
  /** `counted − expected`: negativa si falta. */
  readonly difference: string;
  /** Billetes y monedas contados, valor → cantidad. Solo efectivo. */
  readonly denominations: Readonly<Record<string, number>> | null;
};

/** Se cerró el turno. Hecho inmutable: no se reabre ni se corrige (regla 2). */
export type ShiftClosedPayload = {
  readonly shiftId: string;
  /** El dueño, o un supervisor o administrador. */
  readonly closedBy: string;
  readonly notes: string | null;
  readonly counts: readonly ShiftClosedCount[];
};

export type ShiftOpenedEvent = SyncEventDraft<
  typeof SHIFT_OPENED,
  ShiftOpenedPayload
>;
export type ShiftClosedEvent = SyncEventDraft<
  typeof SHIFT_CLOSED,
  ShiftClosedPayload
>;
