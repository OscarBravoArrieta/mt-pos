/**
 * Entradas y salidas de efectivo del turno, sin red (docs/specs/turnos.md §3).
 */
import { Decimal } from 'decimal.js';
import {
  CASH_MOVEMENT_NOTE_MAX_LENGTH,
  CASH_MOVEMENT_REASONS,
  CASH_MOVEMENT_RECORDED,
  cashMovementNeedsNote,
  type CashMovementReason,
  type CashMovementRecordedPayload,
  type CashMovementType,
} from '@mt-pos/shared-contracts';
import { isUuid, isUuidV7 } from '@mt-pos/shared-domain';
import {
  appendToOutbox,
  type LocalDatabase,
  type LocalTransaction,
} from '@mt-pos/pos-sync';
import type { SessionClock } from './cashier-session';
import { openShiftIn } from './open-shift';
import type { CashMovementRequest } from './shift-bridge';
import { ShiftError } from './shift-error';

const Money = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
const AMOUNT = /^\d{1,12}(\.\d{1,2})?$/;

type MovementRow = {
  shift_id: string;
  user_id: string;
  type: string;
  amount: string;
  reason: string;
  note: string | null;
};

/**
 * Guarda el movimiento y su evento en una transacción (regla 4). `userId` ya
 * está autorizado por quien llama. Repetir el mismo `movementId` no escribe
 * otro: responde `replayed`.
 *
 * No avisa si sale más de lo que debería haber: revelaría lo esperado, y el
 * conteo es a ciegas. Tampoco exige reloj verificado ni base al día, como el
 * cierre: el dinero ya se movió y el arqueo debe poder cuadrar.
 */
export async function recordCashMovement(
  db: LocalDatabase,
  clock: SessionClock,
  input: Omit<CashMovementRequest, 'pin'>,
): Promise<{ readonly replayed: boolean }> {
  const { movementId, shiftId, userId, type } = input;
  // El servidor los exige, y un evento del outbox no se corrige (regla 2).
  if (!isUuid(userId)) throw new ShiftError('UNKNOWN_USER', 'Usuario inválido');
  if (!isUuidV7(movementId)) {
    throw new ShiftError('INVALID_MOVEMENT', 'Id de movimiento inválido');
  }
  const reasons: readonly CashMovementReason[] | undefined = Object.hasOwn(
    CASH_MOVEMENT_REASONS,
    type,
  )
    ? CASH_MOVEMENT_REASONS[type]
    : undefined;
  const note = input.note?.trim() || null;
  if (
    !reasons?.includes(input.reason) ||
    (note === null && cashMovementNeedsNote(input.reason)) ||
    (note?.length ?? 0) > CASH_MOVEMENT_NOTE_MAX_LENGTH
  ) {
    throw new ShiftError('INVALID_MOVEMENT', 'Motivo o nota inválidos');
  }
  if (!AMOUNT.test(input.amount) || new Money(input.amount).isZero()) {
    throw new ShiftError('INVALID_AMOUNT', 'Valor inválido');
  }
  const amount = new Money(input.amount).toFixed(2);
  const now = clock.now();
  return db.transaction(async (tx) => {
    const [saved] = await tx.query<MovementRow>(
      `SELECT shift_id, user_id, type, amount, reason, note
         FROM cash_movement WHERE id = ?`,
      [movementId],
    );
    if (saved) {
      const same =
        saved.shift_id === shiftId &&
        saved.user_id === userId &&
        saved.type === type &&
        saved.amount === amount &&
        saved.reason === input.reason &&
        saved.note === note;
      if (same) return { replayed: true };
      throw new ShiftError(
        'ALREADY_RECORDED',
        'Ese movimiento ya se registró con otros datos',
      );
    }
    const shift = await openShiftIn(tx);
    if (!shift || shift.id !== shiftId) {
      throw new ShiftError('NOT_OPEN', 'Ese turno ya no está abierto');
    }
    // Sin el medio que lleva la base, el arqueo no tendría dónde sumarlo.
    if (!shift.cash_method_id) {
      throw new ShiftError('NO_CASH_METHOD', 'La caja no recibe efectivo');
    }
    const [config] = await tx.query<{ terminal_id: string }>(
      'SELECT terminal_id FROM terminal_config WHERE id = 1',
      [],
    );
    if (!config) throw new ShiftError('UNAVAILABLE', 'Caja sin enrolar');
    await tx.execute(
      `INSERT INTO cash_movement
         (id, shift_id, user_id, type, amount, reason, note, occurred_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        movementId,
        shiftId,
        userId,
        type,
        amount,
        input.reason,
        note,
        now.toISOString(),
      ],
    );
    const payload: CashMovementRecordedPayload = {
      movementId,
      shiftId,
      userId,
      type,
      amount,
      reason: input.reason,
      note,
    };
    await appendToOutbox(
      tx,
      { terminalId: config.terminal_id, now: () => now },
      {
        eventType: CASH_MOVEMENT_RECORDED,
        aggregateType: 'CashMovement',
        aggregateId: movementId,
        payload,
      },
    );
    return { replayed: false };
  });
}

/** Total de entradas y de salidas de un turno. */
export async function cashMovementTotals(
  tx: LocalTransaction,
  shiftId: string,
): Promise<Record<CashMovementType, Decimal>> {
  // Se suma aquí y no con SUM(): los montos son texto decimal.
  const rows = await tx.query<{ type: CashMovementType; amount: string }>(
    'SELECT type, amount FROM cash_movement WHERE shift_id = ?',
    [shiftId],
  );
  const totals = { CASH_IN: new Money(0), CASH_OUT: new Money(0) };
  for (const { type, amount } of rows) {
    totals[type] = totals[type].plus(amount);
  }
  return totals;
}
