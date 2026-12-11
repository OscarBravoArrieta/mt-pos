import { type ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { ClsService } from 'nestjs-cls';
import {
  type AccessTokenClaims,
  type AccessTokenSigner,
  InvalidAccessTokenError,
} from './access-token';
import {
  AccessTokenGuard,
  DEVICE_ID_KEY,
  PLATFORM_USER_ID_KEY,
  Public,
  USER_ID_KEY,
} from './access-token.guard';
import { TENANT_ID_KEY } from './tenant-connection';

const TENANT = '0193a5c2-7b1e-7c3a-9d2f-4e5a6b7c8d9e';
const TOKENS: Record<string, AccessTokenClaims> = {
  caja: {
    kind: 'device',
    tenantId: TENANT,
    deviceId: '0193a5c2-8c2f-7d4b-8e3a-5f6b7c8d9e0f',
  },
  persona: {
    kind: 'user',
    tenantId: TENANT,
    userId: '0193a5c2-9d3a-7e5c-9f4b-6a7b8c9d0e1f',
    platformUserId: '0193a5c2-ae4b-7f6d-8a5c-7b8c9d0e1f2a',
  },
};

class Resolvers {
  @Public()
  open(): void {
    // pública
  }
  closed(): void {
    // exige token
  }
}

function setup() {
  const values = new Map<string, unknown>();
  const cls = {
    set: (key: string, value: unknown) => values.set(key, value),
  } as unknown as ClsService;
  const signer = {
    verifyAny: async (token: string) => {
      const claims = TOKENS[token];
      if (claims) return claims;
      throw new InvalidAccessTokenError('Token inválido');
    },
  } as unknown as AccessTokenSigner;
  const guard = new AccessTokenGuard(new Reflector(), cls, signer);
  return { guard, values };
}

function context(
  handler: keyof Resolvers,
  headers: Record<string, string>,
  type: 'http' | 'graphql' = 'graphql',
): ExecutionContext {
  const req = { headers };
  return {
    getType: () => type,
    getHandler: () => Resolvers.prototype[handler],
    getClass: () => Resolvers,
    getArgByIndex: (i: number) => (i === 2 ? { req } : undefined),
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

describe('AccessTokenGuard', () => {
  it('deja pasar lo marcado con @Public() sin token', async () => {
    const { guard, values } = setup();
    await expect(guard.canActivate(context('open', {}))).resolves.toBe(true);
    expect(values.size).toBe(0);
  });

  it('con un token de caja pone el tenant y el dispositivo en el contexto', async () => {
    const { guard, values } = setup();
    for (const type of ['graphql', 'http'] as const) {
      values.clear();
      await expect(
        guard.canActivate(
          context('closed', { authorization: 'Bearer caja' }, type),
        ),
      ).resolves.toBe(true);
      expect(values.get(TENANT_ID_KEY)).toBe(TENANT);
      expect(values.get(DEVICE_ID_KEY)).toBe(
        (TOKENS['caja'] as { deviceId: string }).deviceId,
      );
      expect(values.has(USER_ID_KEY)).toBe(false);
    }
  });

  it('con un token de persona pone el tenant y el usuario, sin dispositivo', async () => {
    const { guard, values } = setup();
    await expect(
      guard.canActivate(context('closed', { authorization: 'Bearer persona' })),
    ).resolves.toBe(true);
    const persona = TOKENS['persona'] as {
      userId: string;
      platformUserId: string;
    };
    expect(values.get(TENANT_ID_KEY)).toBe(TENANT);
    expect(values.get(USER_ID_KEY)).toBe(persona.userId);
    expect(values.get(PLATFORM_USER_ID_KEY)).toBe(persona.platformUserId);
    expect(values.has(DEVICE_ID_KEY)).toBe(false);
  });

  it('sin token, con otro esquema o con un token inválido responde 401', async () => {
    const { guard, values } = setup();
    const cases: Record<string, string>[] = [
      {},
      { authorization: 'caja' },
      { authorization: 'Basic caja' },
      { authorization: 'Bearer malo' },
    ];
    for (const headers of cases) {
      await expect(
        guard.canActivate(context('closed', headers)),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    }
    expect(values.size).toBe(0);
  });
});
