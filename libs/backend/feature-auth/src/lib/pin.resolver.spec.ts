import {
  PLATFORM_USER_ID_KEY,
  type TenantPrismaService,
  USER_ID_KEY,
  type UserAuthService,
} from '@mt-pos/backend-tenancy';
import { verifyPin } from '@mt-pos/shared-authz';
import { GraphQLError } from 'graphql';
import type { ClsService } from 'nestjs-cls';
import { PinResolver } from './pin.resolver';

const ANA = '0193a5c2-9d3a-7e5c-9f4b-6a7b8c9d0e1f';
const PLATFORM_ANA = '0193a5c2-9d3a-7e5c-9f4b-6a7b8c9d0e20';
const PASSWORD = 'tienda-del-sol-2026';

interface FakeUser {
  id: string;
  pinHash: string | null;
  active: boolean;
  deletedAt: Date | null;
}

function setup(
  session: Record<string, string> = {
    [USER_ID_KEY]: ANA,
    [PLATFORM_USER_ID_KEY]: PLATFORM_ANA,
  },
) {
  const users: FakeUser[] = [
    { id: ANA, pinHash: null, active: true, deletedAt: null },
  ];
  const db = {
    user: {
      updateMany: async ({
        where,
        data,
      }: {
        where: Partial<FakeUser>;
        data: { pinHash: string | null };
      }) => {
        const hits = users.filter(
          (u) =>
            u.id === where.id &&
            u.deletedAt === null &&
            (where.active === undefined || u.active === where.active),
        );
        for (const u of hits) u.pinHash = data.pinHash;
        return { count: hits.length };
      },
    },
  };
  const cls = { get: (key: string) => session[key] } as unknown as ClsService;
  const tenants = { client: async () => db } as unknown as TenantPrismaService;
  const auth = {
    confirmPassword: async (id: string, password: string) =>
      id === PLATFORM_ANA && password === PASSWORD,
  } as unknown as UserAuthService;
  return { resolver: new PinResolver(cls, tenants, auth), users };
}

async function codeOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
    return 'NO_ERROR';
  } catch (error) {
    expect(error).toBeInstanceOf(GraphQLError);
    return (error as GraphQLError).extensions['code'];
  }
}

describe('PinResolver.setMyPin', () => {
  it('guarda el hash del PIN de la persona de la sesión, nunca el PIN', async () => {
    const { resolver, users } = setup();
    expect(await resolver.setMyPin('482913', PASSWORD)).toBe(true);
    const stored = users[0].pinHash;
    expect(stored).toMatch(/^scrypt\$15\$8\$1\$/);
    expect(stored).not.toContain('482913');
    expect(await verifyPin('482913', stored)).toBe(true);
  });

  it('rechaza un PIN mal formado o trivial sin probar la contraseña', async () => {
    const { resolver, users } = setup();
    expect(await codeOf(resolver.setMyPin('4829', PASSWORD))).toBe(
      'PIN_FORMAT',
    );
    expect(await codeOf(resolver.setMyPin('123456', PASSWORD))).toBe(
      'PIN_TRIVIAL',
    );
    expect(users[0].pinHash).toBeNull();
  });

  it('exige la contraseña actual', async () => {
    const { resolver, users } = setup();
    expect(await codeOf(resolver.setMyPin('482913', 'otra'))).toBe(
      'INVALID_CREDENTIALS',
    );
    expect(users[0].pinHash).toBeNull();
  });

  it('un token de caja o un usuario inactivo no ponen PIN', async () => {
    expect(await codeOf(setup({}).resolver.setMyPin('482913', PASSWORD))).toBe(
      'FORBIDDEN',
    );
    const { resolver, users } = setup();
    users[0].active = false;
    expect(await codeOf(resolver.setMyPin('482913', PASSWORD))).toBe(
      'FORBIDDEN',
    );
  });
});

describe('PinResolver.resetUserPin', () => {
  it('borra el PIN de un usuario; uno desconocido da USER_NOT_FOUND', async () => {
    const { resolver, users } = setup();
    users[0].pinHash = 'scrypt$15$8$1$x$y';
    expect(await resolver.resetUserPin(ANA)).toBe(true);
    expect(users[0].pinHash).toBeNull();
    expect(
      await codeOf(
        resolver.resetUserPin('0193a5c2-9d3a-7e5c-9f4b-6a7b8c9d0eff'),
      ),
    ).toBe('USER_NOT_FOUND');
    expect(await codeOf(resolver.resetUserPin('no-es-uuid'))).toBe(
      'USER_NOT_FOUND',
    );
  });
});
