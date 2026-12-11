import { type ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  TENANT_ID_KEY,
  type TenantPrismaService,
  USER_ID_KEY,
} from '@mt-pos/backend-tenancy';
import { type AppRule, SYSTEM_ROLES } from '@mt-pos/shared-authz';
import type { ClsService } from 'nestjs-cls';
import { AbilityService, RULES_CACHE_TTL_MS } from './ability.service';
import { AbilityGuard, CheckAbility } from './check-ability';
import { PrismaRuleLoader, RuleLoader } from './rule-loader';
import { accessibleBy } from './server-ability';

const TENANT = '0193a5c2-7b1e-7c3a-9d2f-4e5a6b7c8d9e';
const ANA = '0193a5c2-9d3a-7e5c-9f4b-6a7b8c9d0e1f';

class FakeLoader extends RuleLoader {
  calls = 0;
  constructor(public rules: AppRule[] | null) {
    super();
  }
  async load(): Promise<AppRule[] | null> {
    this.calls++;
    return this.rules;
  }
}

class TestAbilityService extends AbilityService {
  clock = 0;
  protected override now(): number {
    return this.clock;
  }
}

function fakeCls(values: Record<string, unknown>) {
  const store = new Map(Object.entries(values));
  return {
    get: (key: string) => store.get(key),
    set: (key: string, value: unknown) => store.set(key, value),
    store,
  } as unknown as ClsService & { store: Map<string, unknown> };
}

function setup(
  rules: readonly AppRule[] | null,
  cls = fakeCls({ [TENANT_ID_KEY]: TENANT, [USER_ID_KEY]: ANA }),
) {
  const loader = new FakeLoader(rules ? [...rules] : null);
  const service = new TestAbilityService(cls, loader);
  return { loader, service, cls };
}

describe('AbilityService', () => {
  it('arma la habilidad con los roles e interpola al usuario de la petición', async () => {
    const { service } = setup(SYSTEM_ROLES.cajero);
    const ability = await service.current();
    if (!ability) throw new Error('Se esperaba una habilidad');
    expect(ability.can('create', 'Sale')).toBe(true);
    expect(ability.can('void', 'Sale')).toBe(false);
    // accessibleBy convierte la condición en un where de Prisma.
    expect(accessibleBy(ability, 'read').ofType('Sale')).toEqual({
      OR: [{ cashierId: ANA }],
    });
  });

  it('una petición sin persona (token de caja) no tiene habilidad', async () => {
    const { service, loader } = setup(
      SYSTEM_ROLES.admin,
      fakeCls({ [TENANT_ID_KEY]: TENANT, deviceId: 'caja' }),
    );
    await expect(service.current()).resolves.toBeNull();
    expect(loader.calls).toBe(0);
  });

  it('un usuario inactivo o borrado no tiene habilidad', async () => {
    const { service } = setup(null);
    await expect(service.current()).resolves.toBeNull();
  });

  it('calcula una vez por petición y lee la base una vez cada 30 s', async () => {
    const { service, loader, cls } = setup(SYSTEM_ROLES.supervisor);
    await service.current();
    await service.current();
    expect(loader.calls).toBe(1);

    // Otra petición del mismo usuario, dentro del caché.
    cls.store.delete('mt-pos:ability');
    service.clock = RULES_CACHE_TTL_MS - 1;
    await service.current();
    expect(loader.calls).toBe(1);

    // Vencido: un cambio de rol se nota.
    cls.store.delete('mt-pos:ability');
    loader.rules = [...SYSTEM_ROLES.cajero];
    service.clock = RULES_CACHE_TTL_MS;
    const ability = await service.current();
    expect(loader.calls).toBe(2);
    expect(ability?.can('void', 'Sale')).toBe(false);
  });
});

class Resolvers {
  @CheckAbility('void', 'Sale')
  voidSale(): void {
    // protegida
  }
  free(): void {
    // sin requisito
  }
}

function context(handler: keyof Resolvers): ExecutionContext {
  return {
    getHandler: () => Resolvers.prototype[handler],
    getClass: () => Resolvers,
  } as unknown as ExecutionContext;
}

describe('AbilityGuard y @CheckAbility', () => {
  it('deja pasar a quien tiene el permiso y rechaza con 403 a quien no', async () => {
    const supervisor = new AbilityGuard(
      new Reflector(),
      setup(SYSTEM_ROLES.supervisor).service,
    );
    await expect(supervisor.canActivate(context('voidSale'))).resolves.toBe(
      true,
    );
    const cajero = new AbilityGuard(
      new Reflector(),
      setup(SYSTEM_ROLES.cajero).service,
    );
    await expect(cajero.canActivate(context('voidSale'))).rejects.toThrow(
      ForbiddenException,
    );
    await expect(cajero.canActivate(context('free'))).resolves.toBe(true);
  });

  it('una caja (sin persona) recibe 403', async () => {
    const guard = new AbilityGuard(
      new Reflector(),
      setup(SYSTEM_ROLES.admin, fakeCls({ [TENANT_ID_KEY]: TENANT })).service,
    );
    await expect(guard.canActivate(context('voidSale'))).rejects.toThrow(
      ForbiddenException,
    );
  });
});

describe('PrismaRuleLoader', () => {
  function loaderWith(
    user: { roles: { role: { id: string; rules: unknown } }[] } | null,
  ) {
    const queries: unknown[] = [];
    const tenants = {
      clientFor: async (tenantId: string) => {
        expect(tenantId).toBe(TENANT);
        return {
          user: {
            findFirst: async (query: unknown) => {
              queries.push(query);
              return user;
            },
          },
        };
      },
    } as unknown as TenantPrismaService;
    return { loader: new PrismaRuleLoader(tenants), queries };
  }

  it('suma las reglas de los roles vigentes de un usuario activo', async () => {
    const { loader, queries } = loaderWith({
      roles: [
        { role: { id: 'r1', rules: SYSTEM_ROLES.cajero } },
        { role: { id: 'r2', rules: [{ action: 'read', subject: 'Report' }] } },
      ],
    });
    const rules = await loader.load(TENANT, ANA);
    expect(rules).toHaveLength(SYSTEM_ROLES.cajero.length + 1);
    expect(queries[0]).toMatchObject({
      where: { id: ANA, active: true, deletedAt: null },
    });
  });

  it('ignora un rol con reglas inválidas y devuelve null sin usuario', async () => {
    const { loader } = loaderWith({
      roles: [
        { role: { id: 'malo', rules: [{ action: 'hack', subject: 'all' }] } },
        { role: { id: 'r2', rules: [{ action: 'read', subject: 'Report' }] } },
      ],
    });
    await expect(loader.load(TENANT, ANA)).resolves.toEqual([
      { action: 'read', subject: 'Report' },
    ]);
    await expect(loaderWith(null).loader.load(TENANT, ANA)).resolves.toBeNull();
  });
});
