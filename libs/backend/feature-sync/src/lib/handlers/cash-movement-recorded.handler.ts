import type { Prisma } from '@mt-pos/backend-tenancy';
import {
  CASH_MOVEMENT_NOTE_MAX_LENGTH,
  CASH_MOVEMENT_RECORDED,
  type SyncEvent,
} from '@mt-pos/shared-contracts';
import { isUuid, isUuidV7 } from '@mt-pos/shared-domain';
import {
  RejectEventError,
  type SyncEventHandler,
  type TxClient,
} from '../event-handler';

/**
 * Aplica `CashMovementRecorded`: una entrada o salida de efectivo queda como
 * `CashMovement` (docs/specs/turnos.md §3).
 *
 * No revisa permisos ni si alcanzaba el efectivo: el dinero ya se movió. En
 * `reason` queda el código del motivo y, si hay nota, `CÓDIGO: nota`, igual
 * que en las aperturas del cajón.
 *
 * Un movimiento posterior al cierre de su turno se guarda y deja una
 * incidencia `TURNO`: ese arqueo no lo contó. Pasa al restaurar una copia de
 * la base donde el turno seguía abierto. Uno anterior al cierre que llega
 * tarde es normal.
 */
export class CashMovementRecordedHandler implements SyncEventHandler {
  readonly eventType = CASH_MOVEMENT_RECORDED;
  readonly protocolVersions = [1] as const;
  readonly appliesWithoutShift = true;

  async apply(tx: TxClient, event: SyncEvent, receivedAt: Date): Promise<void> {
    const p = parsePayload(event);
    const occurredAt = new Date(event.occurredAt);
    await tx.cashMovement.create({
      data: {
        id: p.movementId,
        shiftId: p.shiftId,
        terminalId: event.terminalId,
        type: p.type,
        amount: p.amount,
        reason: p.note === null ? p.reason : `${p.reason}: ${p.note}`,
        userId: p.userId,
        occurredAt,
        receivedAt,
      },
    });
    if (p.shiftId === null) return;
    const shift = await tx.cashShift.findUnique({
      where: { id: p.shiftId },
      select: { closedAt: true },
    });
    if (!shift?.closedAt || occurredAt <= shift.closedAt) return;
    await tx.syncConflict.createMany({
      data: [
        {
          eventId: event.eventId,
          terminalId: event.terminalId,
          localSeq: BigInt(event.localSeq),
          eventType: event.eventType,
          reason: `TURNO: el movimiento es posterior al cierre del turno ${p.shiftId}; su arqueo no lo incluye.`,
          event: event as unknown as Prisma.InputJsonValue,
        },
      ],
      skipDuplicates: true,
    });
  }
}

/** Un motivo que este backend no conoce viene de una caja más nueva: se guarda. */
const REASON = /^[A-Z][A-Z_]{0,39}$/;
/** Mayor que 0: un monto con al menos un dígito distinto de cero. */
const AMOUNT = /^(?=.*[1-9])\d{1,16}(\.\d{1,2})?$/;

function parsePayload(event: SyncEvent) {
  const invalid = (detail: string): never => {
    throw new RejectEventError(
      'INVALID_PAYLOAD',
      `CashMovementRecorded: ${detail}`,
    );
  };
  const { payload } = event;
  if (
    typeof payload !== 'object' ||
    payload === null ||
    Array.isArray(payload)
  ) {
    return invalid('payload no es un objeto');
  }
  const p = payload as Record<string, unknown>;
  const text = (name: string, valid: (v: string) => boolean): string => {
    const value = p[name];
    return typeof value === 'string' && valid(value)
      ? value
      : invalid(`${name} inválido`);
  };
  if (Number.isNaN(Date.parse(event.occurredAt))) {
    invalid('occurredAt no es una fecha ISO 8601');
  }
  const movementId = text('movementId', isUuidV7);
  if (movementId !== event.aggregateId) {
    invalid('movementId no coincide con aggregateId');
  }
  const type = p['type'];
  if (type !== 'CASH_IN' && type !== 'CASH_OUT')
    return invalid('type inválido');
  return {
    movementId,
    type: type as 'CASH_IN' | 'CASH_OUT',
    // Nulo solo cuando el servidor lo aplica sin su turno.
    shiftId: p['shiftId'] === null ? null : text('shiftId', isUuidV7),
    userId: text('userId', isUuid),
    amount: text('amount', (v) => AMOUNT.test(v)),
    reason: text('reason', (v) => REASON.test(v)),
    note:
      p['note'] == null
        ? null
        : text(
            'note',
            (v) => v.trim() !== '' && v.length <= CASH_MOVEMENT_NOTE_MAX_LENGTH,
          ),
  };
}
