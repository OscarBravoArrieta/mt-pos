import { type ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { ClsService } from 'nestjs-cls';
import { TENANT_ID_KEY } from '../tenant-connection';
import { DEVICE_ID_KEY, DeviceAuthGuard, Public } from './device-auth.guard';
import { DeviceAuthError, type DeviceAuthService } from './device-auth.service';

const CLAIMS = {
  tenantId: '0193a5c2-7b1e-7c3a-9d2f-4e5a6b7c8d9e',
  deviceId: '0193a5c2-8c2f-7d4b-8e3a-5f6b7c8d9e0f',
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
  const auth = {
    verifyAccessToken: async (token: string) => {
      if (token === 'bueno') return CLAIMS;
      throw new DeviceAuthError('UNAUTHENTICATED', 'Token inválido');
    },
  } as unknown as DeviceAuthService;
  const guard = new DeviceAuthGuard(new Reflector(), cls, auth);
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

describe('DeviceAuthGuard', () => {
  it('deja pasar lo marcado con @Public() sin token', async () => {
    const { guard, values } = setup();
    await expect(guard.canActivate(context('open', {}))).resolves.toBe(true);
    expect(values.size).toBe(0);
  });

  it('con un token válido pone el tenant y el dispositivo en el contexto', async () => {
    const { guard, values } = setup();
    for (const type of ['graphql', 'http'] as const) {
      values.clear();
      await expect(
        guard.canActivate(
          context('closed', { authorization: 'Bearer bueno' }, type),
        ),
      ).resolves.toBe(true);
      expect(values.get(TENANT_ID_KEY)).toBe(CLAIMS.tenantId);
      expect(values.get(DEVICE_ID_KEY)).toBe(CLAIMS.deviceId);
    }
  });

  it('sin token, con otro esquema o con un token inválido responde 401', async () => {
    const { guard, values } = setup();
    for (const headers of [
      {},
      { authorization: 'bueno' },
      { authorization: 'Basic bueno' },
      { authorization: 'Bearer malo' },
    ]) {
      await expect(
        guard.canActivate(context('closed', headers)),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    }
    expect(values.size).toBe(0);
  });
});
