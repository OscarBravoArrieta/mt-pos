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
 *   llegaron por syncPull. Un permiso que la caja no entiende se ignora; una
 *   prohibición que no entiende le niega todo (`rulesFromRoles`).
 * - Solo aparece y entra quien tiene algún rol activo en esta sucursal.
 *
 * Riesgo aceptado: un PIN cambiado o borrado en el servidor sigue sirviendo
 * en una caja sin red hasta su próximo syncPull.
 */
import {
  canOn,
  createAppAbility,
  interpolateRules,
  rulesFromRoles,
  verifyPin,
  type Action,
  type AppAbility,
  type RoleRulesSource,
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

/**
 * Condición SQL: el usuario `u` tiene algún rol activo en esta sucursal. Sin
 * roles (otra sucursal, o la caja recargando tras cambiar de sucursal) no
 * entra a la caja.
 */
const HAS_ACTIVE_ROLE = `EXISTS (
  SELECT 1 FROM pos_user_role ur JOIN pos_role r ON r.id = ur.role_id
   WHERE ur.user_id = u.id AND r.active = 1)`;

/** Usuarios que pueden entrar a esta caja, por nombre. */
export async function listPosUsers(
  db: LocalDatabase,
): Promise<readonly PosUserOption[]> {
  return db.transaction((tx) =>
    tx.query<{ id: string; name: string }>(
      `SELECT u.id, u.name FROM pos_user u
        WHERE u.active = 1 AND u.pin_hash IS NOT NULL AND ${HAS_ACTIVE_ROLE}
        ORDER BY u.name, u.id`,
      [],
    ),
  );
}

/** ¿Puede entrar a esta caja? Las mismas condiciones de `listPosUsers`. */
export async function canEnter(
  tx: LocalTransaction,
  userId: string,
): Promise<boolean> {
  const rows = await tx.query(
    `SELECT u.id FROM pos_user u
      WHERE u.id = ? AND u.active = 1 AND u.pin_hash IS NOT NULL
        AND ${HAS_ACTIVE_ROLE}`,
    [userId],
  );
  return rows.length > 0;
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
  const roles = await tx.query<{ id: string; rules: string }>(
    `SELECT r.id, r.rules FROM pos_user u
       JOIN pos_user_role ur ON ur.user_id = u.id
       JOIN pos_role r ON r.id = ur.role_id
      WHERE u.id = ? AND u.active = 1 AND r.active = 1
      ORDER BY r.id`,
    [userId],
  );
  const sources: RoleRulesSource[] = roles.map((role) => {
    try {
      return { id: role.id, rules: JSON.parse(role.rules) as unknown };
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      // JSON ilegible: no se sabe qué prohibía, `rulesFromRoles` niega todo.
      return { id: role.id, rules: null };
    }
  });
  // Regla por regla: un `can` desconocido se descarta; un `cannot`
  // desconocido niega todo (ver `rulesFromRoles`).
  const { rules } = rulesFromRoles(sources);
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
      has_role: number;
    }>(
      `SELECT u.name, u.pin_hash, u.active, ${HAS_ACTIVE_ROLE} AS has_role
         FROM pos_user u WHERE u.id = ?`,
      [userId],
    );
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
  if (user.has_role !== 1) {
    throw new SignInError(
      'NOT_ALLOWED',
      'El usuario no tiene rol en esta sucursal',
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
    // Otro intento en paralelo pudo bloquear mientras se calculaba el hash:
    // el acierto no entra ni borra ese bloqueo. Si no, varios intentos al
    // tiempo probarían más de MAX_PIN_FAILURES PIN por bloqueo.
    const lockedUntil = await db.transaction(async (tx) => {
      const [current] = await tx.query<{ locked_until: string | null }>(
        'SELECT locked_until FROM pin_attempt WHERE user_id = ?',
        [userId],
      );
      if (
        current?.locked_until &&
        Date.parse(current.locked_until) > now.getTime()
      ) {
        return current.locked_until;
      }
      await tx.execute('DELETE FROM pin_attempt WHERE user_id = ?', [userId]);
      return null;
    });
    if (lockedUntil) {
      throw new SignInError(
        'LOCKED',
        'Usuario bloqueado por intentos fallidos',
        {
          lockedUntil,
        },
      );
    }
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
