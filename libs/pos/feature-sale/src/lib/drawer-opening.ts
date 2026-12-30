/**
 * Registro de una apertura del cajón sin venta, sin red (docs/specs/
 * hardware.md §6). Se escribe **antes** de enviar el pulso: si la impresora
 * falla queda el intento, que es preferible a una apertura sin registro.
 */
import {
  DRAWER_NOTE_MAX_LENGTH,
  DRAWER_OPENED,
  DRAWER_REASONS,
  type DrawerOpenedPayload,
  type DrawerReason,
} from '@mt-pos/shared-contracts';
import { isUuid, newId } from '@mt-pos/shared-domain';
import { appendToOutbox, type LocalDatabase } from '@mt-pos/pos-sync';
import { openShiftIn } from './cash-shift';
import type { SessionClock } from './cashier-session';

export interface DrawerOpeningInput {
  /** Quien puso su PIN. Ya autorizado por quien llama. */
  readonly userId: string;
  readonly printerId: string;
  readonly reason: DrawerReason;
  /** Obligatoria con `OTHER`. */
  readonly note?: string | null;
}

/** El registro no se pudo escribir: no se debe abrir el cajón. */
export class DrawerOpeningError extends Error {
  override readonly name = 'DrawerOpeningError';
}

/** Guarda la apertura y su evento en una transacción (regla 4). */
export async function recordDrawerOpening(
  db: LocalDatabase,
  clock: SessionClock,
  input: DrawerOpeningInput,
): Promise<{ readonly openingId: string }> {
  const note = input.note?.trim() || null;
  if (
    !DRAWER_REASONS.includes(input.reason) ||
    (input.reason === 'OTHER' && note === null) ||
    (note?.length ?? 0) > DRAWER_NOTE_MAX_LENGTH
  ) {
    throw new DrawerOpeningError('Motivo inválido');
  }
  // El servidor los exige, y un evento del outbox no se corrige (regla 2).
  if (!isUuid(input.userId)) throw new DrawerOpeningError('Usuario inválido');

  const openingId = newId();
  const now = clock.now();
  await db.transaction(async (tx) => {
    const [config] = await tx.query<{ terminal_id: string }>(
      'SELECT terminal_id FROM terminal_config WHERE id = 1',
      [],
    );
    if (!config) throw new DrawerOpeningError('La caja no está enrolada');
    // Queda en el turno abierto, si lo hay: abrir el cajón no lo exige.
    const shift = await openShiftIn(tx);
    await tx.execute(
      `INSERT INTO drawer_opening
         (id, user_id, printer_id, reason, note, occurred_at, shift_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        openingId,
        input.userId,
        input.printerId,
        input.reason,
        note,
        now.toISOString(),
        shift?.id ?? null,
      ],
    );
    const payload: DrawerOpenedPayload = {
      openingId,
      userId: input.userId,
      shiftId: shift?.id ?? null,
      reason: input.reason,
      note,
    };
    await appendToOutbox(
      tx,
      { terminalId: config.terminal_id, now: () => now },
      {
        eventType: DRAWER_OPENED,
        aggregateType: 'CashMovement',
        aggregateId: openingId,
        payload,
      },
    );
  });
  return { openingId };
}
