import { Prisma } from '@mt-pos/backend-tenancy';
import {
  SHIFT_CLOSED,
  SHIFT_NOTES_MAX_LENGTH,
  SHIFT_OPENED,
  type SyncEvent,
} from '@mt-pos/shared-contracts';
import { isUuid, isUuidV7 } from '@mt-pos/shared-domain';
import {
  MissingDependencyError,
  RejectEventError,
  type SyncEventHandler,
  type TxClient,
} from '../event-handler';

/**
 * Turnos de caja (docs/specs/turnos.md). No revisan permisos ni si el arqueo
 * cuadra: el turno ya se abrió o se cerró, y se registra como lo vivió la caja.
 */
export class ShiftOpenedHandler implements SyncEventHandler {
  readonly eventType = SHIFT_OPENED;
  readonly protocolVersions = [1] as const;

  async apply(tx: TxClient, event: SyncEvent, receivedAt: Date): Promise<void> {
    const p = reader(event);
    await tx.cashShift.create({
      data: {
        id: p.shiftId,
        terminalId: event.terminalId,
        status: 'OPEN',
        openedBy: p.text(p.body, 'openedBy', isUuid),
        openedAt: p.occurredAt,
        openingCash: p.text(p.body, 'openingCash', isAmount),
        receivedAt,
      },
    });
  }
}

export class ShiftClosedHandler implements SyncEventHandler {
  readonly eventType = SHIFT_CLOSED;
  readonly protocolVersions = [1] as const;

  async apply(tx: TxClient, event: SyncEvent): Promise<void> {
    const p = reader(event);
    const { body } = p;
    const closedBy = p.text(body, 'closedBy', isUuid);
    const notes =
      body['notes'] == null
        ? null
        : p.text(body, 'notes', (v) => v.length <= SHIFT_NOTES_MAX_LENGTH);
    const list = body['counts'];
    if (!Array.isArray(list) || list.length > 100) {
      return p.invalid('counts inválido');
    }
    const counts = (list as unknown[]).map((item) => {
      if (typeof item !== 'object' || item === null) {
        return p.invalid('conteo inválido');
      }
      const c = item as Record<string, unknown>;
      return {
        id: p.text(c, 'id', isUuidV7),
        shiftId: p.shiftId,
        paymentMethodId: p.text(c, 'paymentMethodId', isUuid),
        // Negativo si salió más efectivo del que había registrado.
        expected: p.text(c, 'expected', isSignedAmount),
        counted: p.text(c, 'counted', isAmount),
        difference: p.text(c, 'difference', isSignedAmount),
        denominations:
          c['denominations'] == null
            ? Prisma.DbNull
            : isDenominations(c['denominations'])
              ? c['denominations']
              : p.invalid('denominations inválido'),
      };
    });
    // Primero los conteos: si el turno aún no llega, la llave foránea falla
    // (P2003) y el evento queda como dependencia pendiente, igual que una venta.
    // Una caja sin medios de pago cierra sin conteos: ahí se busca el turno.
    if (counts.length > 0) {
      await tx.cashShiftCount.createMany({ data: counts });
    } else if ((await tx.cashShift.count({ where: { id: p.shiftId } })) === 0) {
      throw new MissingDependencyError(`turno ${p.shiftId}`);
    }
    const closed = await tx.cashShift.updateMany({
      where: { id: p.shiftId, terminalId: event.terminalId, status: 'OPEN' },
      data: { status: 'CLOSED', closedBy, closedAt: p.occurredAt, notes },
    });
    if (closed.count !== 1) {
      p.invalid('el turno ya estaba cerrado o es de otra terminal');
    }
  }
}

const isAmount = (v: string) => /^\d{1,16}(\.\d{1,2})?$/.test(v);
const isSignedAmount = (v: string) => /^-?\d{1,16}(\.\d{1,2})?$/.test(v);
const isDenominations = (v: unknown): v is Record<string, number> =>
  typeof v === 'object' &&
  v !== null &&
  !Array.isArray(v) &&
  Object.entries(v).length <= 50 &&
  Object.entries(v).every(
    ([value, quantity]) =>
      /^\d{1,7}$/.test(value) && Number.isInteger(quantity) && quantity >= 0,
  );

/** Lo común de los dos eventos: el objeto, el turno y la hora. */
function reader(event: SyncEvent) {
  const invalid = (detail: string): never => {
    throw new RejectEventError(
      'INVALID_PAYLOAD',
      `${event.eventType}: ${detail}`,
    );
  };
  const text = (
    from: Record<string, unknown>,
    name: string,
    valid: (v: string) => boolean,
  ): string => {
    const value = from[name];
    return typeof value === 'string' && valid(value)
      ? value
      : invalid(`${name} inválido`);
  };
  const { payload } = event;
  if (
    typeof payload !== 'object' ||
    payload === null ||
    Array.isArray(payload)
  ) {
    return invalid('payload no es un objeto');
  }
  const body = payload as Record<string, unknown>;
  const occurredAt = new Date(event.occurredAt);
  if (Number.isNaN(occurredAt.getTime())) {
    invalid('occurredAt no es una fecha ISO 8601');
  }
  const shiftId = text(body, 'shiftId', isUuidV7);
  if (shiftId !== event.aggregateId) {
    invalid('shiftId no coincide con aggregateId');
  }
  return { body, shiftId, occurredAt, text, invalid };
}
