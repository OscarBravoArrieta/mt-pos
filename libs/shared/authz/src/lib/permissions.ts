/**
 * Permisos con CASL (docs/arquitectura.md §5, «Permisos por rol», decidido el
 * 11 dic 2026). Sin código de servidor: la usan el backend, app-admin y la
 * caja sin red (las reglas viajan nube → caja, §2).
 *
 * - Las reglas viven como datos en `Role.rules` (JSON de reglas crudas de
 *   CASL). Esta librería define el vocabulario y los roles de sistema.
 * - Las condiciones son igualdades simples sobre campos del modelo (p. ej.
 *   `{ cashierId: '${user.id}' }`), que se leen igual con el intérprete de
 *   CASL (navegador, caja) y con `@casl/prisma` (backend).
 */
import {
  createMongoAbility,
  subject as asSubject,
  type MongoAbility,
  type RawRuleOf,
} from '@casl/ability';

/**
 * Acciones. Además del CRUD, las del dominio:
 * - `void`: anular una venta; `refund`: devolución.
 * - `discount`: dar un descuento con permiso (§7).
 * - `open` / `close`: turno de caja.
 */
export const ACTIONS = [
  'manage',
  'create',
  'read',
  'update',
  'delete',
  'void',
  'refund',
  'discount',
  'open',
  'close',
] as const;
export type Action = (typeof ACTIONS)[number];

/**
 * Temas: nombres de modelos del esquema del tenant (así los entiende
 * `@casl/prisma`), más `Report` (reportes, sin modelo propio) y `all`.
 */
export const SUBJECTS = [
  'all',
  'Sale',
  'CashShift',
  'CashMovement',
  'InventoryMovement',
  'Product',
  'Customer',
  'Report',
  'User',
  'Role',
  'TenantSettings',
] as const;
export type Subject = (typeof SUBJECTS)[number];

export type AppAbility = MongoAbility<[Action, Subject]>;
export type AppRule = RawRuleOf<AppAbility>;

/** Roles de sistema del MVP (§7). Se crean como datos en cada tenant. */
export const SYSTEM_ROLE_NAMES = ['admin', 'supervisor', 'cajero'] as const;
export type SystemRoleName = (typeof SYSTEM_ROLE_NAMES)[number];

const OWN = '${user.id}';

export const SYSTEM_ROLES: Readonly<
  Record<SystemRoleName, readonly AppRule[]>
> = {
  admin: [{ action: 'manage', subject: 'all' }],
  supervisor: [
    {
      action: ['create', 'read', 'void', 'refund', 'discount'],
      subject: 'Sale',
    },
    { action: ['open', 'close', 'read'], subject: 'CashShift' },
    { action: ['create', 'read'], subject: 'CashMovement' },
    { action: ['create', 'read'], subject: 'InventoryMovement' },
    { action: 'read', subject: ['Product', 'Customer', 'Report'] },
    { action: 'create', subject: 'Customer' },
  ],
  cajero: [
    { action: 'create', subject: 'Sale', conditions: { cashierId: OWN } },
    { action: 'read', subject: 'Sale', conditions: { cashierId: OWN } },
    {
      action: ['open', 'close', 'read'],
      subject: 'CashShift',
      conditions: { openedBy: OWN },
    },
    {
      action: ['create', 'read'],
      subject: 'CashMovement',
      conditions: { userId: OWN },
    },
    { action: 'read', subject: ['Product', 'Customer'] },
    { action: 'create', subject: 'Customer' },
  ],
};

export function isSystemRoleName(value: unknown): value is SystemRoleName {
  return (
    typeof value === 'string' &&
    (SYSTEM_ROLE_NAMES as readonly string[]).includes(value)
  );
}

/** Regla de `Role.rules` que no se entiende; la regla entera se descarta. */
export class InvalidRuleError extends Error {
  override readonly name = 'InvalidRuleError';
}

const isAction = (v: unknown): v is Action =>
  typeof v === 'string' && (ACTIONS as readonly string[]).includes(v);
const isSubject = (v: unknown): v is Subject =>
  typeof v === 'string' && (SUBJECTS as readonly string[]).includes(v);
const isScalar = (v: unknown) =>
  typeof v === 'string' ||
  typeof v === 'number' ||
  typeof v === 'boolean' ||
  v === null;

function oneOrMany<T>(
  value: unknown,
  guard: (v: unknown) => v is T,
): T | T[] | null {
  if (guard(value)) return value;
  if (Array.isArray(value) && value.length > 0 && value.every(guard)) {
    return value;
  }
  return null;
}

/**
 * Valida el JSON de `Role.rules`. Solo acepta acciones y temas conocidos y
 * condiciones de igualdad simple: una regla con operadores (`$where`, `$ne`…)
 * o campos raros falla entera, en vez de abrir un permiso por accidente.
 */
export function parseRules(json: unknown): AppRule[] {
  if (!Array.isArray(json)) {
    throw new InvalidRuleError('Las reglas deben ser una lista');
  }
  return json.map((raw, index) => {
    const where = `regla ${index}`;
    if (typeof raw !== 'object' || raw === null) {
      throw new InvalidRuleError(`${where}: no es un objeto`);
    }
    const { action, subject, conditions, inverted, ...rest } = raw as Record<
      string,
      unknown
    >;
    if (Object.keys(rest).length > 0) {
      throw new InvalidRuleError(
        `${where}: campos no admitidos (${Object.keys(rest).join(', ')})`,
      );
    }
    const actions = oneOrMany(action, isAction);
    const subjects = oneOrMany(subject, isSubject);
    if (!actions || !subjects) {
      throw new InvalidRuleError(`${where}: acción o tema desconocido`);
    }
    if (inverted !== undefined && typeof inverted !== 'boolean') {
      throw new InvalidRuleError(`${where}: inverted debe ser booleano`);
    }
    const rule: AppRule = { action: actions, subject: subjects };
    if (inverted) rule.inverted = true;
    if (conditions !== undefined) {
      if (
        typeof conditions !== 'object' ||
        conditions === null ||
        Array.isArray(conditions) ||
        Object.entries(conditions).some(
          ([key, value]) => key.startsWith('$') || !isScalar(value),
        )
      ) {
        throw new InvalidRuleError(
          `${where}: las condiciones solo admiten igualdades simples`,
        );
      }
      rule.conditions = { ...conditions };
    }
    return rule;
  });
}

/** Datos con los que se reemplazan los marcadores `${user.id}`. */
export interface RuleContext {
  readonly user: { readonly id: string };
}

/** Reemplaza `${user.id}` en las condiciones por el usuario de la sesión. */
export function interpolateRules(
  rules: readonly AppRule[],
  context: RuleContext,
): AppRule[] {
  return rules.map((rule) => {
    if (!rule.conditions) return { ...rule };
    const conditions = Object.fromEntries(
      Object.entries(rule.conditions as Record<string, unknown>).map(
        ([key, value]) => [key, value === OWN ? context.user.id : value],
      ),
    );
    return { ...rule, conditions };
  });
}

/** Habilidad para el navegador y la caja (intérprete de CASL). */
export function createAppAbility(rules: readonly AppRule[]): AppAbility {
  return createMongoAbility<AppAbility>([...rules]);
}

/**
 * ¿Puede hacer `action` sobre esta fila de `subjectType`? Con las condiciones
 * de las reglas (p. ej. el cajero solo vende como él mismo: `cashierId`).
 */
export function canOn(
  ability: AppAbility,
  action: Action,
  subjectType: Exclude<Subject, 'all'>,
  fields: Readonly<Record<string, unknown>>,
): boolean {
  return ability.can(action, asSubject(subjectType, { ...fields }) as never);
}
