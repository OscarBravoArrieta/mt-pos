import {
  DRAWER_NOTE_MAX_LENGTH,
  DRAWER_OPENED,
  type SyncEvent,
} from '@mt-pos/shared-contracts';
import { isUuid, isUuidV7 } from '@mt-pos/shared-domain';
import {
  RejectEventError,
  type SyncEventHandler,
  type TxClient,
} from '../event-handler';

/**
 * Aplica `DrawerOpened`: una apertura del cajón sin venta queda como
 * `CashMovement` de tipo `DRAWER_OPEN_NO_SALE` y monto 0
 * (docs/specs/hardware.md §6).
 *
 * No revisa permisos: la apertura ya ocurrió y se registra igual. En `reason`
 * queda el código del motivo y, si hay nota, `CÓDIGO: nota`.
 */
export class DrawerOpenedHandler implements SyncEventHandler {
  readonly eventType = DRAWER_OPENED;
  readonly protocolVersions = [1] as const;
  readonly appliesWithoutShift = true;

  async apply(tx: TxClient, event: SyncEvent, receivedAt: Date): Promise<void> {
    const p = parsePayload(event);
    await tx.cashMovement.create({
      data: {
        id: p.openingId,
        shiftId: p.shiftId,
        terminalId: event.terminalId,
        type: 'DRAWER_OPEN_NO_SALE',
        amount: '0',
        reason: p.note === null ? p.reason : `${p.reason}: ${p.note}`,
        userId: p.userId,
        occurredAt: new Date(event.occurredAt),
        receivedAt,
      },
    });
  }
}

/** Un motivo que este backend no conoce viene de una caja más nueva: se guarda. */
const REASON = /^[A-Z][A-Z_]{0,39}$/;

function parsePayload(event: SyncEvent) {
  const invalid = (detail: string): never => {
    throw new RejectEventError('INVALID_PAYLOAD', `DrawerOpened: ${detail}`);
  };
  const text = (value: unknown, valid: (v: string) => boolean, name: string) =>
    typeof value === 'string' && valid(value)
      ? value
      : invalid(`${name} inválido`);

  const { payload } = event;
  if (
    typeof payload !== 'object' ||
    payload === null ||
    Array.isArray(payload)
  ) {
    return invalid('payload no es un objeto');
  }
  const p = payload as Record<string, unknown>;
  if (Number.isNaN(Date.parse(event.occurredAt))) {
    invalid('occurredAt no es una fecha ISO 8601');
  }
  const openingId = text(p['openingId'], isUuidV7, 'openingId');
  if (openingId !== event.aggregateId) {
    invalid('openingId no coincide con aggregateId');
  }
  const reason = text(p['reason'], (v) => REASON.test(v), 'reason');
  const note =
    p['note'] == null
      ? null
      : text(
          p['note'],
          (v) => v.trim() !== '' && v.length <= DRAWER_NOTE_MAX_LENGTH,
          'note',
        );
  if (reason === 'OTHER' && note === null) invalid('OTHER exige note');
  return {
    openingId,
    userId: text(p['userId'], isUuid, 'userId'),
    shiftId:
      p['shiftId'] == null ? null : text(p['shiftId'], isUuid, 'shiftId'),
    reason,
    note,
  };
}
