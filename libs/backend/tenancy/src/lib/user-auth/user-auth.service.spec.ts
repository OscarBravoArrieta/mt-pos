import { generateKeyPairSync } from 'node:crypto';
import type { AuthSession, UserAuthErrorCode } from '@mt-pos/shared-contracts';
import type { TenantStatus } from '../../generated/control-plane/client';
import { AccessTokenSigner } from '../access-token';
import { hashSecret } from '../device-auth/device-secrets';
import { hashPassword, verifyPassword } from './password';
import {
  BROWSER_SESSION_MS,
  PERSISTENT_SESSION_MS,
  RECOVERY_WINDOW_MS,
  ROTATION_GRACE_MS,
  UserAuthError,
  UserAuthService,
} from './user-auth.service';
import {
  type ActivationRecord,
  type MembershipRecord,
  type NewRefreshToken,
  type PlatformUserRecord,
  type RefreshTokenRecord,
  normalizeEmail,
  UserRegistry,
} from './user-registry';

const PASSWORD = 'tienda-del-sol-2026';
const T1 = '0193a5c2-7b1e-7c3a-9d2f-4e5a6b7c8d9e';
const T2 = '0193a5c2-7b1e-7c3a-9d2f-4e5a6b7c8d9f';
const T3 = '0193a5c2-7b1e-7c3a-9d2f-4e5a6b7c8da0';

interface StoredToken extends RefreshTokenRecord {
  readonly tokenHash: string;
}

/** Plano de control en memoria, con la misma semántica que Prisma. */
class MemoryUserRegistry extends UserRegistry {
  readonly users = new Map<
    string,
    PlatformUserRecord & { lastLoginAt?: Date }
  >();
  readonly memberships_: (MembershipRecord & { userId: string })[] = [];
  readonly tokens: StoredToken[] = [];
  readonly activations: (ActivationRecord & { tokenHash: string })[] = [];

  async findUserByEmail(email: string) {
    return (
      [...this.users.values()].find((u) => u.email === normalizeEmail(email)) ??
      null
    );
  }
  async findUser(id: string) {
    return this.users.get(id) ?? null;
  }
  async memberships(userId: string) {
    return this.memberships_.filter((m) => m.userId === userId);
  }
  async recordLogin(userId: string, now: Date) {
    const user = this.users.get(userId);
    if (user) this.users.set(userId, { ...user, lastLoginAt: now });
  }
  async updatePasswordHash(userId: string, hash: string) {
    const user = this.users.get(userId);
    if (user) this.users.set(userId, { ...user, passwordHash: hash });
  }
  async findRefreshToken(tokenHash: string) {
    return this.tokens.find((t) => t.tokenHash === tokenHash) ?? null;
  }
  async createRefreshToken(token: NewRefreshToken) {
    this.tokens.push({ ...token, revokedAt: null, replacedById: null });
  }
  async rotateRefreshToken(oldId: string, next: NewRefreshToken, now: Date) {
    const index = this.tokens.findIndex(
      (t) => t.id === oldId && t.replacedById === null && t.revokedAt === null,
    );
    if (index < 0) return false;
    this.tokens[index] = {
      ...this.tokens[index],
      replacedById: next.id,
      revokedAt: now,
    };
    await this.createRefreshToken(next);
    return true;
  }
  async findRefreshTokenById(id: string) {
    return this.tokens.find((t) => t.id === id) ?? null;
  }
  async reissueRefreshToken(
    presentedId: string,
    unusedId: string,
    next: NewRefreshToken,
    now: Date,
  ) {
    const unused = this.tokens.findIndex(
      (t) => t.id === unusedId && t.revokedAt === null && t.replacedById === null,
    );
    const presented = this.tokens.findIndex(
      (t) => t.id === presentedId && t.replacedById === unusedId,
    );
    if (unused < 0 || presented < 0) return false;
    this.tokens[unused] = { ...this.tokens[unused], revokedAt: now };
    this.tokens[presented] = {
      ...this.tokens[presented],
      replacedById: next.id,
      revokedAt: now,
    };
    await this.createRefreshToken(next);
    return true;
  }
  async revokeFamily(familyId: string, now: Date) {
    this.revokeWhere((t) => t.familyId === familyId, now);
  }
  async revokeAllForUser(userId: string, now: Date) {
    this.revokeWhere((t) => t.userId === userId, now);
  }
  async findActivation(tokenHash: string) {
    return this.activations.find((a) => a.tokenHash === tokenHash) ?? null;
  }
  async completeActivation(
    activationId: string,
    userId: string,
    passwordHash: string,
    now: Date,
  ) {
    const activation = this.activations.find((a) => a.id === activationId);
    if (!activation || activation.usedAt !== null) return false;
    for (const [i, a] of this.activations.entries()) {
      if (a.userId === userId && a.usedAt === null) {
        this.activations[i] = { ...a, usedAt: now };
      }
    }
    await this.updatePasswordHash(userId, passwordHash);
    await this.revokeAllForUser(userId, now);
    return true;
  }

  private revokeWhere(match: (t: StoredToken) => boolean, now: Date) {
    for (const [i, t] of this.tokens.entries()) {
      if (match(t) && t.revokedAt === null) {
        this.tokens[i] = { ...t, revokedAt: now };
      }
    }
  }
}

let storedHash: string;
beforeAll(async () => {
  storedHash = await hashPassword(PASSWORD);
});

function setup(
  tenants: { id: string; status: TenantStatus }[] = [
    { id: T1, status: 'ACTIVE' },
  ],
) {
  let now = new Date('2026-12-11T15:00:00Z');
  const registry = new MemoryUserRegistry();
  registry.users.set('u1', {
    id: 'u1',
    email: 'ana@tiendadelsol.co',
    name: 'Ana Pérez',
    passwordHash: storedHash,
  });
  for (const [i, tenant] of tenants.entries()) {
    registry.memberships_.push({
      userId: 'u1',
      tenantId: tenant.id,
      tenantSlug: `tienda-${i}`,
      tenantName: `Tienda ${i}`,
      tenantStatus: tenant.status,
      tenantUserId: `tu-${i}`,
    });
  }
  const signer = new AccessTokenSigner(
    new Map([['k1', generateKeyPairSync('ed25519').privateKey]]),
    'k1',
  );
  const service = new UserAuthService(registry, signer, () => now);
  return {
    registry,
    signer,
    service,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
    now: () => now,
  };
}

async function rejectsWith(
  promise: Promise<unknown>,
  code: UserAuthErrorCode,
): Promise<UserAuthError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(UserAuthError);
  expect((error as UserAuthError).code).toBe(code);
  return error as UserAuthError;
}

function signedIn(session: AuthSession) {
  if (session.status !== 'signed-in') throw new Error('Se esperaba signed-in');
  return session;
}

const login = (
  service: UserAuthService,
  overrides: Partial<{
    email: string;
    password: string;
    keepLoggedIn: boolean;
  }> = {},
) =>
  service.login({
    email: 'ana@tiendadelsol.co',
    password: PASSWORD,
    keepLoggedIn: false,
    ...overrides,
  });

describe('UserAuthService.login', () => {
  it('con un solo comercio entra directo con un token para ese comercio', async () => {
    const { service, signer, registry, now } = setup();
    const { session, refresh } = await login(service, {
      email: '  ANA@TiendaDelSol.co ',
    });
    const s = signedIn(session);
    expect(s.tenant).toEqual({ id: T1, name: 'Tienda 0', suspended: false });
    expect(s.user).toEqual({ name: 'Ana Pérez', email: 'ana@tiendadelsol.co' });
    await expect(signer.verifyUser(s.accessToken, now())).resolves.toEqual({
      tenantId: T1,
      userId: 'tu-0',
      platformUserId: 'u1',
    });
    // El refresh token se guarda solo como hash.
    expect(registry.tokens).toHaveLength(1);
    expect(registry.tokens[0].tokenHash).toBe(hashSecret(refresh.token));
    expect(JSON.stringify(registry.tokens)).not.toContain(refresh.token);
    expect(registry.users.get('u1')?.lastLoginAt).toBeDefined();
  });

  it('sin «mantener la sesión» la cookie es de navegador con 12 horas de límite', async () => {
    const { service, now } = setup();
    const { refresh } = await login(service);
    expect(refresh.persistent).toBe(false);
    expect(refresh.expiresAt.getTime() - now().getTime()).toBe(
      BROWSER_SESSION_MS,
    );
    const kept = await login(service, { keepLoggedIn: true });
    expect(kept.refresh.persistent).toBe(true);
    expect(kept.refresh.expiresAt.getTime() - now().getTime()).toBe(
      PERSISTENT_SESSION_MS,
    );
  });

  it('correo inexistente, contraseña errada y cuenta sin activar responden igual', async () => {
    const { service, registry } = setup();
    registry.users.set('u2', {
      id: 'u2',
      email: 'invitado@tiendadelsol.co',
      name: 'Invitado',
      passwordHash: '!',
    });
    await rejectsWith(
      login(service, { email: 'nadie@tiendadelsol.co' }),
      'INVALID_CREDENTIALS',
    );
    await rejectsWith(
      login(service, { password: 'otra-contraseña' }),
      'INVALID_CREDENTIALS',
    );
    await rejectsWith(
      login(service, { email: 'invitado@tiendadelsol.co', password: '!' }),
      'INVALID_CREDENTIALS',
    );
    expect(registry.tokens).toHaveLength(0);
  });

  it('con varios comercios pide elegir y no emite token de acceso', async () => {
    const { service, registry } = setup([
      { id: T1, status: 'ACTIVE' },
      { id: T2, status: 'SUSPENDED' },
      { id: T3, status: 'CANCELLED' },
    ]);
    const { session } = await login(service);
    expect(session).toEqual({
      status: 'choose-tenant',
      user: { name: 'Ana Pérez', email: 'ana@tiendadelsol.co' },
      tenants: [
        { id: T1, name: 'Tienda 0', suspended: false },
        { id: T2, name: 'Tienda 1', suspended: true },
      ],
    });
    expect(registry.tokens[0].tenantId).toBeNull();
  });

  it('sin comercios a los que entrar responde NO_TENANT_ACCESS', async () => {
    const { service, registry } = setup([
      { id: T1, status: 'CANCELLED' },
      { id: T2, status: 'PROVISIONING' },
    ]);
    await rejectsWith(login(service), 'NO_TENANT_ACCESS');
    expect(registry.tokens).toHaveLength(0);
  });
});

describe('UserAuthService.confirmPassword', () => {
  it('confirma la contraseña de la persona y rechaza otra o una persona inexistente', async () => {
    const { service } = setup();
    expect(await service.confirmPassword('u1', PASSWORD)).toBe(true);
    expect(await service.confirmPassword('u1', 'otra-contraseña')).toBe(false);
    expect(await service.confirmPassword('no-existe', PASSWORD)).toBe(false);
    // La persona inexistente verifica contra el hash señuelo con los parámetros
    // reales (N = 2^17): con las pruebas en paralelo pasa de los 5 s por defecto.
  }, 30_000);
});

describe('UserAuthService.selectTenant y refresh', () => {
  it('elige un comercio de los suyos y rechaza uno ajeno', async () => {
    const { service, signer, now } = setup([
      { id: T1, status: 'ACTIVE' },
      { id: T2, status: 'ACTIVE' },
    ]);
    const first = await login(service);
    const chosen = await service.selectTenant(first.refresh.token, T2);
    const s = signedIn(chosen.session);
    expect(s.tenant.id).toBe(T2);
    await expect(
      signer.verifyUser(s.accessToken, now()),
    ).resolves.toMatchObject({
      tenantId: T2,
      userId: 'tu-1',
    });
    // El refresh siguiente recuerda el comercio elegido.
    const refreshed = await service.refresh(chosen.refresh.token);
    expect(signedIn(refreshed.session).tenant.id).toBe(T2);
    await rejectsWith(
      service.selectTenant(refreshed.refresh.token, T3),
      'NO_TENANT_ACCESS',
    );
  });

  it('rota en cada uso; la sesión de navegador conserva su límite y la persistente se renueva', async () => {
    const { service, registry, advance, now } = setup();
    const browser = await login(service);
    advance(60 * 60 * 1000);
    const next = await service.refresh(browser.refresh.token);
    expect(next.refresh.token).not.toBe(browser.refresh.token);
    expect(next.refresh.expiresAt).toEqual(browser.refresh.expiresAt);
    expect(registry.tokens[0].replacedById).toBe(registry.tokens[1].id);
    expect(registry.tokens[1].familyId).toBe(registry.tokens[0].familyId);

    const kept = await login(service, { keepLoggedIn: true });
    advance(10 * 24 * 60 * 60 * 1000);
    const renewed = await service.refresh(kept.refresh.token);
    expect(renewed.refresh.persistent).toBe(true);
    expect(renewed.refresh.expiresAt.getTime() - now().getTime()).toBe(
      PERSISTENT_SESSION_MS,
    );
  });

  it('el refresh vencido no sirve', async () => {
    const { service, advance } = setup();
    const { refresh } = await login(service);
    advance(BROWSER_SESSION_MS);
    await rejectsWith(service.refresh(refresh.token), 'INVALID_SESSION');
    await rejectsWith(service.refresh(''), 'INVALID_SESSION');
    await rejectsWith(service.refresh('desconocido'), 'INVALID_SESSION');
  });

  it('reusar un refresh cuyo sucesor ya se usó revoca toda la sesión', async () => {
    const { service, registry, advance } = setup();
    const first = await login(service);
    const second = await service.refresh(first.refresh.token);
    advance(ROTATION_GRACE_MS);
    const third = await service.refresh(second.refresh.token);
    // Alguien presenta el token viejo (copia robada).
    await rejectsWith(service.refresh(first.refresh.token), 'INVALID_SESSION');
    expect(registry.tokens.every((t) => t.revokedAt !== null)).toBe(true);
    // El legítimo también queda fuera: debe ingresar de nuevo.
    await rejectsWith(service.refresh(third.refresh.token), 'INVALID_SESSION');
  });

  it('respuesta perdida: si nadie usó el sucesor, el token viejo sigue la sesión', async () => {
    const { service, registry, advance } = setup([
      { id: T1, status: 'ACTIVE' },
      { id: T2, status: 'ACTIVE' },
    ]);
    const first = await login(service, { keepLoggedIn: true });
    const chosen = await service.selectTenant(first.refresh.token, T2);
    // La respuesta con la cookie nueva no llegó: el navegador sigue con la
    // vieja y vuelve a refrescar pasado el margen de las dos pestañas.
    advance(60 * 1000);
    const recovered = await service.refresh(first.refresh.token);
    // Sigue desde el sucesor: el comercio que se eligió y la misma sesión.
    expect(signedIn(recovered.session).tenant.id).toBe(T2);
    expect(recovered.refresh.persistent).toBe(true);
    const byToken = (token: string) =>
      registry.tokens.find((t) => t.tokenHash === hashSecret(token));
    const lost = byToken(chosen.refresh.token);
    expect(lost?.revokedAt).not.toBeNull();
    expect(lost?.replacedById).toBeNull();
    expect(byToken(first.refresh.token)?.replacedById).toBe(
      byToken(recovered.refresh.token)?.id,
    );
    expect(byToken(recovered.refresh.token)?.familyId).toBe(lost?.familyId);
    await expect(
      service.refresh(recovered.refresh.token),
    ).resolves.toBeDefined();
  });

  it('presentar el sucesor anulado por una recuperación revoca la sesión', async () => {
    const { service, registry, advance } = setup();
    const first = await login(service);
    // El dueño recibió el sucesor, pero una copia del token viejo se adelanta.
    const owner = await service.refresh(first.refresh.token);
    advance(ROTATION_GRACE_MS);
    const copy = await service.refresh(first.refresh.token);
    // Cuando el dueño usa el suyo, hay dos copias de la sesión: se revoca.
    await rejectsWith(service.refresh(owner.refresh.token), 'INVALID_SESSION');
    expect(registry.tokens.every((t) => t.revokedAt !== null)).toBe(true);
    await rejectsWith(service.refresh(copy.refresh.token), 'INVALID_SESSION');
    // Y el token viejo ya no recupera nada.
    await rejectsWith(service.refresh(first.refresh.token), 'INVALID_SESSION');
  });

  it('la recuperación no revive una sesión cerrada ni un sucesor vencido', async () => {
    const { service, registry, advance } = setup();
    const closed = await login(service);
    await service.refresh(closed.refresh.token);
    await service.logout(closed.refresh.token);
    advance(ROTATION_GRACE_MS);
    await rejectsWith(service.refresh(closed.refresh.token), 'INVALID_SESSION');

    const browser = await login(service);
    await service.refresh(browser.refresh.token);
    advance(BROWSER_SESSION_MS);
    await rejectsWith(
      service.refresh(browser.refresh.token),
      'INVALID_SESSION',
    );
    expect(registry.tokens.every((t) => t.revokedAt !== null)).toBe(true);
  });

  it('dos pestañas que refrescan a la vez: la segunda falla sin revocar la sesión', async () => {
    const { service, registry, advance } = setup();
    const first = await login(service);
    const winner = await service.refresh(first.refresh.token);
    advance(ROTATION_GRACE_MS - 1);
    await rejectsWith(service.refresh(first.refresh.token), 'INVALID_SESSION');
    const live = registry.tokens.find(
      (t) => t.tokenHash === hashSecret(winner.refresh.token),
    );
    expect(live?.revokedAt).toBeNull();
    // La pestaña reintenta con la cookie nueva y sigue.
    await expect(service.refresh(winner.refresh.token)).resolves.toBeDefined();
  });

  it('dos pestañas tras una respuesta perdida: la segunda no anula lo que recuperó la primera', async () => {
    const { service, registry, advance } = setup();
    const first = await login(service, { keepLoggedIn: true });
    await service.refresh(first.refresh.token);
    // La respuesta se perdió; mucho después las dos pestañas refrescan con
    // la cookie vieja y la primera recupera.
    advance(60 * 1000);
    const recovered = await service.refresh(first.refresh.token);
    // La segunda llega cuando la primera ya confirmó: «recién rotado», sin
    // anular el sucesor de la primera ni revocar.
    advance(ROTATION_GRACE_MS - 1);
    await rejectsWith(service.refresh(first.refresh.token), 'INVALID_SESSION');
    const live = registry.tokens.find(
      (t) => t.tokenHash === hashSecret(recovered.refresh.token),
    );
    expect(live?.revokedAt).toBeNull();
    // La pestaña reintenta con la cookie nueva y sigue.
    await expect(
      service.refresh(recovered.refresh.token),
    ).resolves.toBeDefined();
  });

  it('un token rotado recupera solo dentro de las 24 h; después revoca la sesión', async () => {
    const { service, registry, advance } = setup();
    const inside = await login(service, { keepLoggedIn: true });
    await service.refresh(inside.refresh.token);
    advance(RECOVERY_WINDOW_MS - 1);
    await expect(service.refresh(inside.refresh.token)).resolves.toBeDefined();

    const outside = await login(service, { keepLoggedIn: true });
    const owner = await service.refresh(outside.refresh.token);
    // El dueño dejó la pestaña cerrada un día: una copia del token viejo no
    // entra, y la sesión se revoca (el sucesor del dueño también).
    advance(RECOVERY_WINDOW_MS);
    await rejectsWith(
      service.refresh(outside.refresh.token),
      'INVALID_SESSION',
    );
    const family = registry.tokens.filter(
      (t) =>
        t.familyId ===
        registry.tokens.find(
          (r) => r.tokenHash === hashSecret(owner.refresh.token),
        )?.familyId,
    );
    expect(family.every((t) => t.revokedAt !== null)).toBe(true);
    await rejectsWith(service.refresh(owner.refresh.token), 'INVALID_SESSION');
  });

  it('si pierde el acceso al comercio, el refresh deja de servir para él', async () => {
    const { service, registry } = setup();
    const { refresh } = await login(service);
    registry.memberships_[0] = {
      ...registry.memberships_[0],
      tenantStatus: 'CANCELLED',
    };
    await rejectsWith(service.refresh(refresh.token), 'NO_TENANT_ACCESS');
  });
});

describe('UserAuthService.logout', () => {
  it('revoca la sesión y es idempotente', async () => {
    const { service, registry } = setup();
    const { refresh } = await login(service);
    const other = await login(service);
    await service.logout(refresh.token);
    await service.logout(refresh.token);
    await service.logout(undefined);
    await service.logout('desconocido');
    await rejectsWith(service.refresh(refresh.token), 'INVALID_SESSION');
    // Otra sesión (otro navegador) sigue viva.
    expect(registry.tokens.filter((t) => t.revokedAt === null)).toHaveLength(1);
    await expect(service.refresh(other.refresh.token)).resolves.toBeDefined();
  });
});

describe('UserAuthService.activate', () => {
  function withActivation(token = 'enlace-de-activacion') {
    const context = setup();
    context.registry.users.set('u2', {
      id: 'u2',
      email: 'nuevo@tiendadelsol.co',
      name: 'Nuevo',
      passwordHash: '!',
    });
    context.registry.memberships_.push({
      ...context.registry.memberships_[0],
      userId: 'u2',
      tenantUserId: 'tu-nuevo',
    });
    const expiresAt = new Date(context.now().getTime() + 24 * 60 * 60 * 1000);
    context.registry.activations.push(
      {
        id: 'a1',
        userId: 'u2',
        tokenHash: hashSecret(token),
        expiresAt,
        usedAt: null,
      },
      {
        id: 'a0',
        userId: 'u2',
        tokenHash: hashSecret('viejo'),
        expiresAt,
        usedAt: null,
      },
    );
    return context;
  }

  it('fija la contraseña, gasta el enlace (y los anteriores) y permite ingresar', async () => {
    const { service, registry } = withActivation();
    await service.activate('enlace-de-activacion', 'mi-clave-nueva-2026');
    const user = registry.users.get('u2');
    await expect(
      verifyPassword('mi-clave-nueva-2026', user?.passwordHash ?? ''),
    ).resolves.toBe(true);
    expect(registry.activations.every((a) => a.usedAt !== null)).toBe(true);
    await rejectsWith(
      service.activate('enlace-de-activacion', 'otra-clave-nueva-2026'),
      'ACTIVATION_INVALID',
    );
    await rejectsWith(
      service.activate('viejo', 'otra-clave-nueva-2026'),
      'ACTIVATION_INVALID',
    );
    const { session } = await login(service, {
      email: 'nuevo@tiendadelsol.co',
      password: 'mi-clave-nueva-2026',
    });
    expect(signedIn(session).tenant.id).toBe(T1);
  });

  it('rechaza contraseñas cortas sin gastar el enlace', async () => {
    const { service, registry } = withActivation();
    await rejectsWith(
      service.activate('enlace-de-activacion', 'corta'),
      'WEAK_PASSWORD',
    );
    expect(registry.activations[0].usedAt).toBeNull();
  });

  it('rechaza enlaces vencidos o desconocidos', async () => {
    const { service, advance } = withActivation();
    await rejectsWith(
      service.activate('otro', 'mi-clave-nueva-2026'),
      'ACTIVATION_INVALID',
    );
    advance(24 * 60 * 60 * 1000);
    await rejectsWith(
      service.activate('enlace-de-activacion', 'mi-clave-nueva-2026'),
      'ACTIVATION_INVALID',
    );
  });
});
