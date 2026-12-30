/**
 * Turnos de caja, sin red (docs/specs/turnos.md): abrir, cerrar con arqueo y
 * saber en qué turno cae una venta.
 *
 * El cierre calcula lo esperado en la misma transacción que cierra: ninguna
 * venta puede entrar al turno después de calcularlo.
 */
import { Decimal } from 'decimal.js';
import {
  SHIFT_CLOSED,
  SHIFT_NOTES_MAX_LENGTH,
  SHIFT_OPENED,
  type ShiftClosedCount,
  type ShiftClosedPayload,
  type ShiftOpenedPayload,
} from '@mt-pos/shared-contracts';
import { canOn, type AppAbility } from '@mt-pos/shared-authz';
import { isUuid, newId } from '@mt-pos/shared-domain';
import {
  appendToOutbox,
  type LocalDatabase,
  type LocalTransaction,
} from '@mt-pos/pos-sync';
import {
  authorize,
  canEnter,
  listPosUsers,
  loadAbility,
  SignInError,
  type SessionClock,
} from './cashier-session';
import { registerProblem } from './register-problem';
import { cashMovementTotals, recordCashMovement } from './cash-movement';
import { openShiftIn, type OpenShiftRow } from './open-shift';
import { ShiftError } from './shift-error';
import type {
  CashMovementRequest,
  ClosedShift,
  CloseShiftRequest,
  OpenShiftRequest,
  ShiftCountInput,
  ShiftMethod,
  ShiftPort,
  ShiftResult,
  ShiftState,
} from './shift-bridge';

const Money = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
/** Cabe en Decimal(18,2) del servidor aunque se sumen muchos. */
const AMOUNT = /^\d{1,12}(\.\d{1,2})?$/;

/**
 * ¿Puede vender en ese turno? Quien puede cerrarlo: su dueño, un supervisor o
 * un administrador.
 */
export function canSellInShift(
  ability: AppAbility,
  shift: { readonly opened_by: string },
): boolean {
  return canOn(ability, 'close', 'CashShift', { openedBy: shift.opened_by });
}

/**
 * Terminal de la caja si ya maneja turnos: enrolada y con un servidor que
 * alguna vez anunció `cashShifts`. Antes, un `ShiftOpened` se quedaría en el
 * outbox y las ventas del turno no se podrían aplicar.
 */
async function shiftTerminal(tx: LocalTransaction): Promise<string | null> {
  const [row] = await tx.query<{ terminal_id: string }>(
    `SELECT t.terminal_id FROM terminal_config t
       JOIN sync_state s ON s.id = 1
      WHERE t.id = 1 AND s.cash_shifts_since IS NOT NULL`,
    [],
  );
  return row?.terminal_id ?? null;
}

async function requireTerminal(tx: LocalTransaction): Promise<string> {
  const terminal = await shiftTerminal(tx);
  if (!terminal) {
    throw new ShiftError('UNAVAILABLE', 'La caja aún no maneja turnos');
  }
  return terminal;
}

/** Abre el turno de `userId`, ya autorizado por quien llama. */
export async function openShift(
  db: LocalDatabase,
  clock: SessionClock,
  input: { readonly userId: string; readonly openingCash: string },
): Promise<{ readonly shiftId: string }> {
  if (!AMOUNT.test(input.openingCash)) {
    throw new ShiftError('INVALID_AMOUNT', 'Base de efectivo inválida');
  }
  if (!isUuid(input.userId)) {
    throw new ShiftError('UNKNOWN_USER', 'Usuario inválido');
  }
  const openingCash = new Money(input.openingCash).toFixed(2);
  const now = clock.now();
  return db.transaction(async (tx) => {
    const terminalId = await requireTerminal(tx);
    if (await openShiftIn(tx)) {
      throw new ShiftError('ALREADY_OPEN', 'Ya hay un turno abierto');
    }
    // Si la caja no puede vender, tampoco abre. Cerrar sí se puede siempre:
    // el arqueo no debe quedar atrapado por el reloj.
    const problem = await registerProblem(tx, now);
    if (problem) throw new ShiftError(problem.code, problem.message);
    const [cash] = await tx.query<{ id: string }>(
      `SELECT id FROM payment_method WHERE type = 'CASH' AND active = 1
        ORDER BY allows_change DESC, code LIMIT 1`,
      [],
    );
    if (!cash && !new Money(openingCash).isZero()) {
      throw new ShiftError('NO_CASH_METHOD', 'La caja no recibe efectivo');
    }
    const shiftId = newId();
    await tx.execute(
      `INSERT INTO cash_shift
         (id, opened_by, opened_at, opening_cash, cash_method_id)
       VALUES (?, ?, ?, ?, ?)`,
      [shiftId, input.userId, now.toISOString(), openingCash, cash?.id ?? null],
    );
    const payload: ShiftOpenedPayload = {
      shiftId,
      openedBy: input.userId,
      openingCash,
    };
    await appendToOutbox(
      tx,
      { terminalId, now: () => now },
      {
        eventType: SHIFT_OPENED,
        aggregateType: 'CashShift',
        aggregateId: shiftId,
        payload,
      },
    );
    return { shiftId };
  });
}

/**
 * Medios de pago que se cuentan: los activos, los que tuvieron ventas en el
 * turno (aunque se hayan desactivado después) y el que lleva la base.
 */
async function methodsToCount(
  tx: LocalTransaction,
  shift: OpenShiftRow,
): Promise<ShiftMethod[]> {
  const rows = await tx.query<{ id: string; name: string; type: string }>(
    `SELECT id, name, type FROM payment_method
      WHERE active = 1 OR id = ? OR id IN (
        SELECT p.payment_method_id FROM sale_payment p
          JOIN sale s ON s.id = p.sale_id WHERE s.shift_id = ?)
      ORDER BY type <> 'CASH', name, id`,
    [shift.cash_method_id, shift.id],
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    isCash: r.type === 'CASH',
  }));
}

/** Decimal del conteo, o `null` si los billetes no suman lo contado. */
function countedAmount(count: ShiftCountInput): Decimal | null {
  if (typeof count.counted !== 'string' || !AMOUNT.test(count.counted)) {
    return null;
  }
  const counted = new Money(count.counted);
  if (count.denominations == null) return counted;
  let sum = new Money(0);
  for (const [value, quantity] of Object.entries(count.denominations)) {
    if (
      !/^[1-9]\d{0,6}$/.test(value) ||
      !Number.isInteger(quantity) ||
      quantity < 0 ||
      quantity > 1_000_000
    ) {
      return null;
    }
    sum = sum.plus(new Money(value).times(quantity));
  }
  return sum.eq(counted) ? counted : null;
}

/** Cierra el turno. `userId` ya está autorizado por quien llama. */
export async function closeShift(
  db: LocalDatabase,
  clock: SessionClock,
  input: Omit<CloseShiftRequest, 'pin'>,
): Promise<ClosedShift> {
  const notes = input.notes?.trim() || null;
  if ((notes?.length ?? 0) > SHIFT_NOTES_MAX_LENGTH) {
    throw new ShiftError('INVALID_NOTES', 'Nota muy larga');
  }
  if (!isUuid(input.userId)) {
    throw new ShiftError('UNKNOWN_USER', 'Usuario inválido');
  }
  const now = clock.now();
  return db.transaction(async (tx) => {
    const terminalId = await requireTerminal(tx);
    const shift = await openShiftIn(tx);
    if (!shift || shift.id !== input.shiftId) {
      throw new ShiftError('NOT_OPEN', 'Ese turno ya no está abierto');
    }
    const methods = await methodsToCount(tx, shift);
    const given = new Map(input.counts.map((c) => [c.paymentMethodId, c]));
    if (
      given.size !== input.counts.length ||
      given.size !== methods.length ||
      methods.some((m) => !given.has(m.id))
    ) {
      throw new ShiftError('INVALID_COUNTS', 'Falta o sobra un medio de pago');
    }
    // Se suma aquí y no con SUM(): los montos son texto decimal.
    const payments = await tx.query<{ method: string; amount: string }>(
      `SELECT p.payment_method_id AS method, p.amount FROM sale_payment p
         JOIN sale s ON s.id = p.sale_id WHERE s.shift_id = ?`,
      [shift.id],
    );
    const expected = new Map<string, Decimal>();
    const add = (method: string, amount: Decimal.Value) =>
      expected.set(method, (expected.get(method) ?? new Money(0)).plus(amount));
    if (shift.cash_method_id) add(shift.cash_method_id, shift.opening_cash);
    // `amount` ya es lo que se quedó en la caja, sin el vuelto.
    for (const p of payments) add(p.method, p.amount);
    const moved = await cashMovementTotals(tx, shift.id);
    if (shift.cash_method_id) {
      // Puede quedar negativo: salió más de lo que había registrado.
      add(shift.cash_method_id, moved.CASH_IN.minus(moved.CASH_OUT));
    }

    const counts = methods.map((method): ShiftClosedCount => {
      const count = given.get(method.id) as ShiftCountInput;
      const counted = countedAmount(count);
      if (!counted || (count.denominations != null && !method.isCash)) {
        throw new ShiftError('INVALID_AMOUNT', `Conteo inválido: ${method.id}`);
      }
      const due = expected.get(method.id) ?? new Money(0);
      return {
        id: newId(),
        paymentMethodId: method.id,
        expected: due.toFixed(2),
        counted: counted.toFixed(2),
        difference: counted.minus(due).toFixed(2),
        denominations: count.denominations ?? null,
      };
    });
    const closedAt = now.toISOString();
    await tx.execute(
      'UPDATE cash_shift SET closed_by = ?, closed_at = ?, notes = ? WHERE id = ?',
      [input.userId, closedAt, notes, shift.id],
    );
    for (const c of counts) {
      await tx.execute(
        `INSERT INTO cash_shift_count (id, shift_id, payment_method_id,
           expected, counted, difference, denominations)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          c.id,
          shift.id,
          c.paymentMethodId,
          c.expected,
          c.counted,
          c.difference,
          c.denominations && JSON.stringify(c.denominations),
        ],
      );
    }
    const payload: ShiftClosedPayload = {
      shiftId: shift.id,
      closedBy: input.userId,
      notes,
      counts,
    };
    await appendToOutbox(
      tx,
      { terminalId, now: () => now },
      {
        eventType: SHIFT_CLOSED,
        aggregateType: 'CashShift',
        aggregateId: shift.id,
        payload,
      },
    );
    return {
      shiftId: shift.id,
      closedAt,
      cashIn: moved.CASH_IN.toFixed(2),
      cashOut: moved.CASH_OUT.toFixed(2),
      lines: counts.map((c, i) => ({
        paymentMethodId: c.paymentMethodId,
        name: methods[i]?.name ?? '',
        expected: c.expected,
        counted: c.counted,
        difference: c.difference,
      })),
    };
  });
}

/** Lo que ve la pantalla. Nunca lo esperado: el conteo es a ciegas. */
export async function shiftState(db: LocalDatabase): Promise<ShiftState> {
  const users = await listPosUsers(db);
  return db.transaction(async (tx) => {
    const enabled = (await shiftTerminal(tx)) !== null;
    const shift = await openShiftIn(tx);
    if (!shift) return { enabled, users, shift: null };
    const [owner] = await tx.query<{ name: string }>(
      'SELECT name FROM pos_user WHERE id = ?',
      [shift.opened_by],
    );
    return {
      enabled,
      users,
      shift: {
        id: shift.id,
        openedByName: owner?.name ?? '',
        openedAt: shift.opened_at,
        openingCash: shift.opening_cash,
        methods: await methodsToCount(tx, shift),
      },
    };
  });
}

/**
 * Puente de turnos sobre la base local: comprueba el PIN y el permiso y
 * convierte los rechazos en resultados. Corre en el envoltorio nativo.
 */
export function createShiftDesk(
  db: LocalDatabase,
  clock: SessionClock,
  onError: (error: unknown) => void = () => undefined,
  /**
   * Abre el cajón después de un movimiento; sin él, la caja no tiene cajón. Debe
   * responder pronto: la confirmación del movimiento la espera.
   */
  openDrawer?: () => Promise<'opened' | 'none'>,
): ShiftPort {
  async function run<T>(work: () => Promise<T>): Promise<ShiftResult<T>> {
    try {
      return { ok: true, value: await work() };
    } catch (error) {
      if (error instanceof ShiftError) {
        return { ok: false, failure: error.code };
      }
      if (error instanceof SignInError) {
        const lockedUntil = error.detail?.lockedUntil;
        return { ok: false, failure: error.code, lockedUntil };
      }
      onError(error);
      return { ok: false, failure: 'STORAGE' };
    }
  }
  // Llega por IPC: los tipos no están garantizados.
  const credentials = (
    request: OpenShiftRequest | CloseShiftRequest | CashMovementRequest,
  ) => {
    const { userId, pin } = request ?? {};
    if (typeof userId !== 'string' || typeof pin !== 'string') {
      throw new ShiftError('UNKNOWN_USER', 'Falta el usuario o el PIN');
    }
    return { supervisorId: userId, pin };
  };
  return {
    state: () => run(() => shiftState(db)),
    open: (request) =>
      run(async () => {
        const who = credentials(request);
        if (typeof request.openingCash !== 'string') {
          throw new ShiftError('INVALID_AMOUNT', 'Base de efectivo inválida');
        }
        await authorize(db, clock, {
          ...who,
          action: 'open',
          subject: 'CashShift',
          fields: { openedBy: who.supervisorId },
        });
        // Vender y cerrar exigen `close`: sin él dejaría la caja trabada.
        const ability = await db.transaction((tx) =>
          loadAbility(tx, who.supervisorId),
        );
        if (!canSellInShift(ability, { opened_by: who.supervisorId })) {
          throw new SignInError('NOT_ALLOWED', 'No podría cerrar su turno');
        }
        await openShift(db, clock, {
          userId: who.supervisorId,
          openingCash: request.openingCash,
        });
        return null;
      }),
    close: (request) =>
      run(async () => {
        const who = credentials(request);
        const { shiftId, counts, notes } = request;
        if (
          !Array.isArray(counts) ||
          counts.some((c) => typeof c !== 'object' || c === null)
        ) {
          throw new ShiftError('INVALID_COUNTS', 'Conteo inválido');
        }
        if (notes != null && typeof notes !== 'string') {
          throw new ShiftError('INVALID_NOTES', 'Nota inválida');
        }
        const { shift, ownerCanEnter } = await db.transaction(async (tx) => {
          const shift = await openShiftIn(tx);
          return {
            shift,
            ownerCanEnter: shift ? await canEnter(tx, shift.opened_by) : true,
          };
        });
        if (!shift || shift.id !== shiftId) {
          throw new ShiftError('NOT_OPEN', 'Ese turno ya no está abierto');
        }
        // Dueño desactivado, sin rol o sin PIN: lo cierra cualquiera que pueda
        // cerrar un turno propio, para que la caja no quede sin vender.
        await authorize(db, clock, {
          ...who,
          action: 'close',
          subject: 'CashShift',
          fields: {
            openedBy: ownerCanEnter ? shift.opened_by : who.supervisorId,
          },
        });
        if (!ownerCanEnter && !notes?.trim()) {
          const ability = await db.transaction((tx) =>
            loadAbility(tx, who.supervisorId),
          );
          if (!canSellInShift(ability, shift)) {
            throw new ShiftError('NOTES_REQUIRED', 'Falta la nota');
          }
        }
        return closeShift(db, clock, {
          shiftId,
          userId: who.supervisorId,
          counts,
          notes,
        });
      }),
    move: (request) =>
      run(async () => {
        const who = credentials(request);
        const { movementId, shiftId, type, amount, reason, note } = request;
        if (typeof amount !== 'string') {
          throw new ShiftError('INVALID_AMOUNT', 'Valor inválido');
        }
        if (note != null && typeof note !== 'string') {
          throw new ShiftError('INVALID_MOVEMENT', 'Nota inválida');
        }
        await authorize(db, clock, {
          ...who,
          action: 'create',
          subject: 'CashMovement',
          fields: { userId: who.supervisorId },
        });
        const { shift, ability } = await db.transaction(async (tx) => ({
          shift: await openShiftIn(tx),
          ability: await loadAbility(tx, who.supervisorId),
        }));
        // Si ya no está abierto, `recordCashMovement` decide: puede ser el
        // reintento de un movimiento que sí se guardó.
        if (shift?.id === shiftId && !canSellInShift(ability, shift)) {
          throw new ShiftError(
            'SHIFT_OF_ANOTHER_CASHIER',
            'El turno abierto es de otro cajero',
          );
        }
        const { replayed } = await recordCashMovement(db, clock, {
          movementId,
          shiftId,
          userId: who.supervisorId,
          type,
          amount,
          reason,
          note,
        });
        // Ya quedó guardado: que el cajón falle no cambia el resultado.
        if (replayed || !openDrawer) return { drawer: 'none' } as const;
        try {
          return { drawer: await openDrawer() };
        } catch (error) {
          onError(error);
          return { drawer: 'failed' } as const;
        }
      }),
  };
}
