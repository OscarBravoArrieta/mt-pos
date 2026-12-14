import { subject } from '@casl/ability';
import {
  canOn,
  createAppAbility,
  interpolateRules,
  InvalidRuleError,
  isSystemRoleName,
  parseRules,
  SYSTEM_ROLES,
} from './permissions';

const ANA = '0193a5c2-9d3a-7e5c-9f4b-6a7b8c9d0e1f';
const BETO = '0193a5c2-ae4b-7f6d-8a5c-7b8c9d0e1f2a';

const abilityOf = (role: keyof typeof SYSTEM_ROLES, userId = ANA) =>
  createAppAbility(
    interpolateRules(parseRules(SYSTEM_ROLES[role]), { user: { id: userId } }),
  );

describe('roles de sistema', () => {
  it('admin puede todo', () => {
    const admin = abilityOf('admin');
    expect(admin.can('delete', 'Role')).toBe(true);
    expect(admin.can('void', 'Sale')).toBe(true);
    expect(admin.can('update', 'TenantSettings')).toBe(true);
  });

  it('supervisor anula, devuelve, ajusta inventario y ve reportes, sin administrar', () => {
    const supervisor = abilityOf('supervisor');
    for (const [action, subj] of [
      ['void', 'Sale'],
      ['refund', 'Sale'],
      ['discount', 'Sale'],
      ['close', 'CashShift'],
      ['create', 'InventoryMovement'],
      ['read', 'Report'],
    ] as const) {
      expect(supervisor.can(action, subj)).toBe(true);
    }
    expect(supervisor.can('read', 'Role')).toBe(false);
    expect(supervisor.can('update', 'TenantSettings')).toBe(false);
    expect(supervisor.can('update', 'Product')).toBe(false);
  });

  it('cajero vende y maneja solo su propio turno', () => {
    const cajero = abilityOf('cajero');
    expect(cajero.can('create', subject('Sale', { cashierId: ANA }))).toBe(
      true,
    );
    expect(cajero.can('create', subject('Sale', { cashierId: BETO }))).toBe(
      false,
    );
    expect(cajero.can('close', subject('CashShift', { openedBy: ANA }))).toBe(
      true,
    );
    expect(cajero.can('close', subject('CashShift', { openedBy: BETO }))).toBe(
      false,
    );
    expect(
      cajero.can('create', subject('CashMovement', { userId: BETO })),
    ).toBe(false);
    for (const action of ['void', 'refund', 'discount'] as const) {
      expect(cajero.can(action, 'Sale')).toBe(false);
    }
    expect(cajero.can('create', 'InventoryMovement')).toBe(false);
    expect(cajero.can('read', 'Report')).toBe(false);
  });

  it('los nombres de sistema se reconocen', () => {
    expect(isSystemRoleName('cajero')).toBe(true);
    expect(isSystemRoleName('mesero')).toBe(false);
    expect(isSystemRoleName(undefined)).toBe(false);
  });
});

describe('parseRules', () => {
  it('acepta reglas válidas, con listas e inverted', () => {
    expect(
      parseRules([
        { action: ['read', 'create'], subject: 'Customer' },
        { action: 'delete', subject: 'Customer', inverted: true },
      ]),
    ).toEqual([
      { action: ['read', 'create'], subject: 'Customer' },
      { action: 'delete', subject: 'Customer', inverted: true },
    ]);
  });

  it('rechaza entera la regla con acciones, temas, campos u operadores desconocidos', () => {
    for (const bad of [
      'no-es-lista',
      [null],
      [{ action: 'hack', subject: 'Sale' }],
      [{ action: 'read', subject: 'Secretos' }],
      [{ action: [], subject: 'Sale' }],
      [{ action: 'read', subject: 'Sale', fields: ['total'] }],
      [{ action: 'read', subject: 'Sale', inverted: 'sí' }],
      [{ action: 'read', subject: 'Sale', conditions: { $where: 'x' } }],
      [
        {
          action: 'read',
          subject: 'Sale',
          conditions: { cashierId: { $ne: ANA } },
        },
      ],
    ]) {
      expect(() => parseRules(bad)).toThrow(InvalidRuleError);
    }
  });
});

describe('interpolateRules', () => {
  it('reemplaza solo el marcador del usuario y no toca las reglas originales', () => {
    const rules = parseRules(SYSTEM_ROLES.cajero);
    const mine = interpolateRules(rules, { user: { id: ANA } });
    expect(mine[0].conditions).toEqual({ cashierId: ANA });
    expect(rules[0].conditions).toEqual({ cashierId: '${user.id}' });
  });
});

describe('canOn', () => {
  const ANA = '0193a5c2-9d3a-7e5c-9f4b-6a7b8c9d0e1f';
  const LUIS = '0193a5c2-9d3a-7e5c-9f4b-6a7b8c9d0e20';

  it('el cajero vende solo como él mismo; el supervisor como cualquiera', () => {
    const cajero = createAppAbility(
      interpolateRules(SYSTEM_ROLES.cajero, { user: { id: ANA } }),
    );
    expect(canOn(cajero, 'create', 'Sale', { cashierId: ANA })).toBe(true);
    expect(canOn(cajero, 'create', 'Sale', { cashierId: LUIS })).toBe(false);
    expect(canOn(cajero, 'void', 'Sale', { cashierId: ANA })).toBe(false);

    const supervisor = createAppAbility(SYSTEM_ROLES.supervisor);
    expect(canOn(supervisor, 'void', 'Sale', { cashierId: ANA })).toBe(true);
  });
});
