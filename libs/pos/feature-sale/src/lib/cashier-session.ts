/**
 * Entrada del cajero con su PIN, sin red (docs/arquitectura.md §5, «Usuarios
 * con PIN en la caja», decidido el 14 dic 2026).
 *
 * - Se elige el usuario y se digita el PIN: los hashes llevan sal, así que la
 *   caja no puede buscar a alguien solo por su PIN.
 * - 5 PIN errados seguidos bloquean al usuario 5 minutos; cada bloqueo nuevo
 *   duplica el tiempo. Un PIN correcto reinicia los intentos y los bloqueos:
 *   quien adivina nunca acierta, así que su espera sigue creciendo.
 * - Los permisos son las reglas de CASL de sus roles en esta sucursal, que
 *   llegaron por syncPull. Un rol con reglas que la caja no entiende se
 *   ignora: mejor un permiso de menos que uno de más.
 *
 * Riesgo aceptado: un PIN cambiado o borrado en el servidor sigue sirviendo
 * en una caja sin red hasta su próximo syncPull.
 */
import {
  canOn,
  createAppAbility,
  interpolateRules,
  InvalidRuleError,
  parseRules,
  verifyPin,
  type Action,
  type AppAbility,
  type AppRule,
  type Subject,
} from '@mt-pos/shared-authz';
import type { LocalDatabase, LocalTransaction } from '@mt-pos/pos-sync';

export const MAX_PIN_FAILURES = 5;
export const FIRST_LOCKOUT_MS = 5 * 60 * 1000;

export interface CashierSession {
  readonly userId: string;
  readonly name: string;
  readonly ability: AppAbility;
}

/** Quien aparece en la lista para entrar: activo y con PIN. */
export interface PosUserOption {
  readonly id: string;
  readonly name: string;
}

export type SignInErrorCode =
  'UNKNOWN_USER' | 'NO_PIN' | 'WRONG_PIN' | 'LOCKED' | 'NOT_ALLOWED';

/** `code` es para la interfaz, que muestra el mensaje por i18n. */
export class SignInError extends Error {
  override readonly name = 'SignInError';
  constructor(
    readonly code: SignInErrorCode,
    message: string,
    /** LOCKED: hasta cuándo (ISO 8601). WRONG_PIN: intentos que quedan. */
    readonly detail?: { readonly lockedUntil?: string; readonly left?: number },
  ) {
    super(message);
  }
}

export interface SessionClock {
  readonly now: () => Date;
}

/** Usuarios que pueden entrar a esta caja, por nombre. */
export async function listPosUsers(
  db: LocalDatabase,
): Promise<readonly PosUserOption[]> {
  return db.transaction((tx) =>
    tx.query<{ id: string; name: string }>(
      `SELECT id, name FROM pos_user
        WHERE active = 1 AND pin_hash IS NOT NULL
        ORDER BY name, id`,
      [],
    ),
  );
}

/** Entra con el PIN. Lanza `SignInError` si no puede. */
export async function signIn(
  db: LocalDatabase,
  clock: SessionClock,
  userId: string,
  pin: string,
): Promise<CashierSession> {
  const user = await checkPin(db, clock, userId, pin);
  const ability = await db.transaction((tx) => loadAbility(tx, userId));
  return { userId, name: user.name, ability };
}

/**
 * Un supervisor autoriza con su PIN algo que el cajero no puede hacer.
 * Devuelve `authorizedBy`, que la operación guarda y envía al servidor.
 */
export async function authorize(
  db: LocalDatabase,
  clock: SessionClock,
  request: {
    readonly supervisorId: string;
    readonly pin: string;
    readonly action: Action;
    readonly subject: Exclude<Subject, 'all'>;
    readonly fields?: Readonly<Record<string, unknown>>;
  },
): Promise<{ readonly authorizedBy: string }> {
  await checkPin(db, clock, request.supervisorId, request.pin);
  const ability = await db.transaction((tx) =>
    loadAbility(tx, request.supervisorId),
  );
  if (!canOn(ability, request.action, request.subject, request.fields ?? {})) {
    throw new SignInError(
      'NOT_ALLOWED',
      'Este usuario no puede autorizar esta acción',
    );
  }
  return { authorizedBy: request.supervisorId };
}

/**
 * Habilidad CASL de un usuario activo de la caja, con sus roles activos de
 * esta sucursal. Usuario desconocido o inactivo: sin permisos.
 */
export async function loadAbility(
  tx: LocalTransaction,
  userId: string,
): Promise<AppAbility> {
  const roles = await tx.query<{ rules: string }>(
    `SELECT r.rules FROM pos_user u
       JOIN pos_user_role ur ON ur.user_id = u.id
       JOIN pos_role r ON r.id = ur.role_id
      WHERE u.id = ? AND u.active = 1 AND r.active = 1
      ORDER BY r.id`,
    [userId],
  );
  const rules: AppRule[] = [];
  for (const role of roles) {
    try {
      rules.push(...parseRules(JSON.parse(role.rules)));
    } catch (error) {
      if (!(
        error instanceof InvalidRuleError || error instanceof SyntaxError
      )) {
        throw error;
      }
      // Rol con reglas que esta versión no entiende: se ignora.
    }
  }
  return createAppAbility(interpolateRules(rules, { user: { id: userId } }));
}

type AttemptRow = {
  failures: number;
  lockouts: number;
  locked_until: string | null;
};

/**
 * Verifica el PIN con el bloqueo por intentos. El hash (unos 170 ms) se
 * calcula fuera de la transacción: no detiene una venta en otra ventana.
 */
async function checkPin(
  db: LocalDatabase,
  clock: SessionClock,
  userId: string,
  pin: string,
): Promise<{ name: string }> {
  const { user, attempt } = await db.transaction(async (tx) => {
    const [u] = await tx.query<{
      name: string;
      pin_hash: string | null;
      active: number;
    }>('SELECT name, pin_hash, active FROM pos_user WHERE id = ?', [userId]);
    const [a] = await tx.query<AttemptRow>(
      'SELECT failures, lockouts, locked_until FROM pin_attempt WHERE user_id = ?',
      [userId],
    );
    return { user: u, attempt: a };
  });
  if (!user || user.active !== 1) {
    throw new SignInError('UNKNOWN_USER', 'Usuario desconocido');
  }
  if (!user.pin_hash) {
    throw new SignInError(
      'NO_PIN',
      'El usuario no tiene PIN: póngalo en app-admin',
    );
  }
  const now = clock.now();
  if (
    attempt?.locked_until &&
    Date.parse(attempt.locked_until) > now.getTime()
  ) {
    throw new SignInError('LOCKED', 'Usuario bloqueado por intentos fallidos', {
      lockedUntil: attempt.locked_until,
    });
  }

  if (await verifyPin(pin, user.pin_hash)) {
    await db.transaction((tx) =>
      tx.execute('DELETE FROM pin_attempt WHERE user_id = ?', [userId]),
    );
    return { name: user.name };
  }

  const failure = await db.transaction(async (tx) => {
    const [current] = await tx.query<AttemptRow>(
      'SELECT failures, lockouts, locked_until FROM pin_attempt WHERE user_id = ?',
      [userId],
    );
    // Otro intento concurrente pudo bloquear mientras se calculaba el hash:
    // se respeta ese bloqueo y no se reescribe (si no, el intento siguiente lo borraría).
    if (
      current?.locked_until &&
      Date.parse(current.locked_until) > now.getTime()
    ) {
      return { failures: 0, lockedUntil: current.locked_until };
    }
    const failures = (current?.failures ?? 0) + 1;
    let lockouts = current?.lockouts ?? 0;
    let lockedUntil: string | null = null;
    if (failures >= MAX_PIN_FAILURES) {
      lockouts += 1;
      lockedUntil = new Date(
        now.getTime() + FIRST_LOCKOUT_MS * 2 ** (lockouts - 1),
      ).toISOString();
    }
    await tx.execute(
      `INSERT INTO pin_attempt (user_id, failures, lockouts, locked_until)
         VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET
         failures = excluded.failures,
         lockouts = excluded.lockouts,
         locked_until = excluded.locked_until`,
      [userId, lockedUntil ? 0 : failures, lockouts, lockedUntil],
    );
    return { failures, lockedUntil };
  });
  if (failure.lockedUntil) {
    throw new SignInError('LOCKED', 'Usuario bloqueado por intentos fallidos', {
      lockedUntil: failure.lockedUntil,
    });
  }
  throw new SignInError('WRONG_PIN', 'PIN incorrecto', {
    left: MAX_PIN_FAILURES - failure.failures,
  });
}
