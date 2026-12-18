import type { TenantStatus } from '../../generated/control-plane/client';
import { hashSecret } from '../device-auth/device-secrets';
import {
  ACTIVATION_TTL_MS,
  activationLink,
  type InviteControlPlane,
  InviteError,
  type InviteErrorCode,
  type InviteTenantDb,
  inviteUser,
  type InviteUserInput,
} from './invite-user';

const TENANT = '0193a5c2-7b1e-7c3a-9d2f-4e5a6b7c8d9e';
const NOW = new Date('2026-12-11T15:00:00Z');

function setup(status: TenantStatus = 'ACTIVE') {
  const platformUsers = new Map<
    string,
    { id: string; name: string; hasPassword: boolean }
  >();
  const memberships = new Map<
    string,
    { tenantUserId: string; isOwner: boolean }
  >();
  const activations: {
    userId: string;
    tokenHash: string;
    createdBy: string;
    expiresAt: Date;
  }[] = [];
  const controlPlane: InviteControlPlane = {
    findTenant: async (idOrSlug) =>
      idOrSlug === 'tienda-sol' || idOrSlug === TENANT
        ? { id: TENANT, slug: 'tienda-sol', status }
        : null,
    findOperator: async (email) =>
      email === 'soporte@marjo.co' ? 'operador-1' : null,
    findPlatformUser: async (email) => {
      const user = platformUsers.get(email);
      return user ? { id: user.id, hasPassword: user.hasPassword } : null;
    },
    createPlatformUser: async ({ id, email, name }) => {
      platformUsers.set(email, { id, name, hasPassword: false });
    },
    findMembership: async (userId) =>
      memberships.get(userId)?.tenantUserId ?? null,
    upsertMembership: async ({ userId, tenantUserId, isOwner }) => {
      const current = memberships.get(userId);
      memberships.set(userId, {
        tenantUserId: current?.tenantUserId ?? tenantUserId,
        isOwner: current?.isOwner || isOwner,
      });
    },
    createActivation: async (data) => {
      activations.push(data);
    },
  };

  const users = new Map<string, { email: string; name: string }>();
  const roles = new Map<string, string>();
  const roleRules = new Map<string, unknown>();
  /** Roles propios del comercio (no de sistema), por nombre. */
  const customRoles = new Set<string>();
  const userRoles = new Set<string>();
  const tenantDb: InviteTenantDb = {
    findUserByEmail: async (email) =>
      [...users.entries()].find(([, u]) => u.email === email)?.[0] ?? null,
    upsertUser: async ({ id, email, name }) => {
      users.set(id, { email, name: users.get(id)?.name ?? name });
    },
    ensureSystemRole: async (name, rules) => {
      if (customRoles.has(name)) return null;
      if (!roles.has(name)) roles.set(name, `rol-${name}`);
      if (!roleRules.has(name)) roleRules.set(name, rules);
      return roles.get(name) as string;
    },
    ensureUserRole: async (userId, roleId) => {
      userRoles.add(`${userId}:${roleId}`);
    },
  };
  const invite = (overrides: Partial<InviteUserInput> = {}) =>
    inviteUser(
      { controlPlane, tenantDb: async () => tenantDb, clock: () => NOW },
      {
        tenant: 'tienda-sol',
        email: 'Ana@TiendaDelSol.co ',
        name: 'Ana Pérez',
        operatorEmail: 'soporte@marjo.co',
        owner: true,
        ...overrides,
      },
    );
  return {
    invite,
    platformUsers,
    memberships,
    activations,
    users,
    roles,
    roleRules,
    customRoles,
    userRoles,
  };
}

async function rejectsWith(promise: Promise<unknown>, code: InviteErrorCode) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(InviteError);
  expect((error as InviteError).code).toBe(code);
}

describe('inviteUser', () => {
  it('crea la persona, el usuario del comercio con rol admin y un enlace de 24 horas', async () => {
    const ctx = setup();
    const result = await ctx.invite();
    const person = ctx.platformUsers.get('ana@tiendadelsol.co');
    expect(person?.id).toBe(result.platformUserId);
    expect(ctx.memberships.get(result.platformUserId)).toEqual({
      tenantUserId: result.tenantUserId,
      isOwner: true,
    });
    expect(ctx.users.get(result.tenantUserId)).toEqual({
      email: 'ana@tiendadelsol.co',
      name: 'Ana Pérez',
    });
    expect([...ctx.roles.keys()]).toEqual(['admin']);
    expect(ctx.roleRules.get('admin')).toEqual([
      { action: 'manage', subject: 'all' },
    ]);
    expect(ctx.userRoles.size).toBe(1);

    expect(result.activationToken).toMatch(/^[\w-]{43}$/);
    expect(result.activationExpiresAt).toEqual(
      new Date(NOW.getTime() + ACTIVATION_TTL_MS),
    );
    // Solo se guarda el hash del token.
    expect(ctx.activations).toEqual([
      {
        userId: result.platformUserId,
        tokenHash: hashSecret(result.activationToken as string),
        createdBy: 'operador-1',
        expiresAt: result.activationExpiresAt,
      },
    ]);
  });

  it('es idempotente: repetirla reusa la persona y el usuario y emite otro enlace', async () => {
    const ctx = setup();
    const first = await ctx.invite();
    const second = await ctx.invite({ owner: false });
    expect(second.platformUserId).toBe(first.platformUserId);
    expect(second.tenantUserId).toBe(first.tenantUserId);
    expect(ctx.users.size).toBe(1);
    expect(ctx.userRoles.size).toBe(1);
    // Invitar sin --owner no le quita la propiedad.
    expect(ctx.memberships.get(first.platformUserId)?.isOwner).toBe(true);
    expect(second.activationToken).not.toBe(first.activationToken);
    expect(ctx.activations).toHaveLength(2);
  });

  it('reusa el usuario del comercio con el mismo correo (p. ej. un cajero)', async () => {
    const ctx = setup();
    const existing = '0193a5c2-0000-7000-8000-00000000c0de';
    ctx.users.set(existing, { email: 'ana@tiendadelsol.co', name: 'Ana' });
    const result = await ctx.invite();
    expect(result.tenantUserId).toBe(existing);
    expect(ctx.users.get(existing)?.name).toBe('Ana');
  });

  it('a quien ya tiene contraseña (otro comercio) no le emite enlace', async () => {
    const ctx = setup();
    ctx.platformUsers.set('ana@tiendadelsol.co', {
      id: 'p-ana',
      name: 'Ana',
      hasPassword: true,
    });
    const result = await ctx.invite();
    expect(result.platformUserId).toBe('p-ana');
    expect(result.activationToken).toBeNull();
    expect(ctx.activations).toHaveLength(0);
    expect(ctx.memberships.has('p-ana')).toBe(true);
  });

  it('valida datos, tenant y operador antes de escribir', async () => {
    const ctx = setup();
    await rejectsWith(ctx.invite({ email: 'no-es-correo' }), 'INVALID_INPUT');
    await rejectsWith(ctx.invite({ name: '  ' }), 'INVALID_INPUT');
    await rejectsWith(ctx.invite({ tenant: 'otra' }), 'TENANT_NOT_FOUND');
    await rejectsWith(
      ctx.invite({ operatorEmail: 'intruso@x.co' }),
      'OPERATOR_NOT_ALLOWED',
    );
    expect(ctx.platformUsers.size).toBe(0);
    expect(ctx.users.size).toBe(0);
    await rejectsWith(setup('SUSPENDED').invite(), 'TENANT_NOT_ACTIVE');
  });
});

describe('inviteUser con --role', () => {
  it('crea el rol de sistema pedido con sus reglas y los roles se suman', async () => {
    const ctx = setup();
    const result = await ctx.invite({ role: 'cajero', owner: false });
    expect([...ctx.roles.keys()]).toEqual(['cajero']);
    expect(ctx.roleRules.get('cajero')).toContainEqual({
      action: 'create',
      subject: 'Sale',
      conditions: { cashierId: '${user.id}' },
    });
    await ctx.invite({ role: 'supervisor', owner: false });
    expect(ctx.userRoles).toEqual(
      new Set([
        `${result.tenantUserId}:rol-cajero`,
        `${result.tenantUserId}:rol-supervisor`,
      ]),
    );
  });

  it('rechaza roles desconocidos y un dueño que no sea admin', async () => {
    const ctx = setup();
    await rejectsWith(
      ctx.invite({ role: 'mesero' as 'cajero', owner: false }),
      'INVALID_INPUT',
    );
    await rejectsWith(ctx.invite({ role: 'cajero' }), 'INVALID_INPUT');
    expect(ctx.platformUsers.size).toBe(0);
  });

  it('no usa un rol propio del comercio que se llame como el de sistema', async () => {
    const ctx = setup();
    // Un rol propio «cajero» podría tener `manage all`.
    ctx.customRoles.add('cajero');
    await rejectsWith(
      ctx.invite({ role: 'cajero', owner: false }),
      'ROLE_CONFLICT',
    );
    // No escribe nada: ni la persona, ni el usuario, ni el enlace.
    expect(ctx.platformUsers.size).toBe(0);
    expect(ctx.users.size).toBe(0);
    expect(ctx.userRoles.size).toBe(0);
    expect(ctx.activations).toHaveLength(0);
    // Los demás roles de sistema siguen sirviendo.
    await expect(
      ctx.invite({ role: 'supervisor', owner: false }),
    ).resolves.toBeDefined();
  });
});

describe('activationLink', () => {
  it('pone el token en el fragmento, que el navegador no envía al servidor', () => {
    expect(activationLink('https://admin.marjo.co/', 'abc')).toBe(
      'https://admin.marjo.co/activar#abc',
    );
  });
});
