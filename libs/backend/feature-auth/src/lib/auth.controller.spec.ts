import { HttpException, HttpStatus } from '@nestjs/common';
import {
  type AuthResult,
  UserAuthError,
  type UserAuthService,
} from '@mt-pos/backend-tenancy';
import type { AuthSession } from '@mt-pos/shared-contracts';
import type { Request, Response } from 'express';
import { AuthController } from './auth.controller';
import { REFRESH_COOKIE } from './refresh-cookie';

const SESSION: AuthSession = {
  status: 'signed-in',
  user: { name: 'Ana Pérez', email: 'ana@tiendadelsol.co' },
  tenant: { id: 't1', name: 'Tienda del Sol', suspended: false },
  accessToken: 'jwt',
  expiresAt: '2026-12-11T15:15:00.000Z',
};

function result(persistent: boolean): AuthResult {
  return {
    session: SESSION,
    refresh: {
      token: 'nuevo-refresh',
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      persistent,
    },
  };
}

function setup(service: Partial<Record<keyof UserAuthService, unknown>>) {
  const calls: { method: string; args: unknown[] }[] = [];
  const auth = Object.fromEntries(
    Object.entries(service).map(([method, impl]) => [
      method,
      (...args: unknown[]) => {
        calls.push({ method, args });
        return (impl as (...a: unknown[]) => unknown)(...args);
      },
    ]),
  ) as unknown as UserAuthService;
  const controller = new AuthController(auth);
  const cookies: { name: string; value?: string; options: unknown }[] = [];
  const res = {
    cookie: (name: string, value: string, options: unknown) =>
      cookies.push({ name, value, options }),
    clearCookie: (name: string, options: unknown) =>
      cookies.push({ name, options }),
  } as unknown as Response;
  const req = (cookie?: string, contentType = 'application/json'): Request =>
    ({
      cookies: cookie ? { [REFRESH_COOKIE]: cookie } : {},
      is: (type: string) => (type === contentType ? type : false),
    }) as unknown as Request;
  return { controller, calls, cookies, res, req };
}

async function httpError(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HttpException);
  const http = error as HttpException;
  return { status: http.getStatus(), body: http.getResponse() };
}

describe('AuthController', () => {
  it('login entrega la sesión y pone el refresh solo en la cookie', async () => {
    const { controller, calls, cookies, res, req } = setup({
      login: async () => result(false),
    });
    const session = await controller.login(req(), res, {
      email: 'ana@tiendadelsol.co',
      password: 'tienda-del-sol-2026',
      keepLoggedIn: 'sí' as unknown as boolean,
    });
    expect(session).toEqual(SESSION);
    expect(JSON.stringify(session)).not.toContain('nuevo-refresh');
    // Solo `true` cuenta como «mantener la sesión».
    expect(calls[0].args[0]).toMatchObject({ keepLoggedIn: false });
    expect(cookies).toEqual([
      {
        name: REFRESH_COOKIE,
        value: 'nuevo-refresh',
        options: {
          httpOnly: true,
          secure: true,
          sameSite: 'strict',
          path: '/api/auth',
        },
      },
    ]);
  });

  it('con «mantener la sesión» la cookie lleva Max-Age', async () => {
    const { controller, cookies, res, req } = setup({
      login: async () => result(true),
    });
    await controller.login(req(), res, {
      email: 'a@b.co',
      password: 'x',
      keepLoggedIn: true,
    });
    const options = cookies[0].options as { maxAge: number };
    expect(options.maxAge).toBeGreaterThan(29 * 24 * 60 * 60 * 1000);
  });

  it('refresh y select-tenant leen el refresh de la cookie', async () => {
    const { controller, calls, res, req } = setup({
      refresh: async () => result(false),
      selectTenant: async () => result(false),
    });
    await controller.refresh(req('viejo'), res);
    await controller.selectTenant(req('viejo'), res, { tenantId: 't2' });
    await controller.selectTenant(req(), res, {
      tenantId: 7 as unknown as string,
    });
    expect(calls.map((c) => c.args)).toEqual([
      ['viejo'],
      ['viejo', 't2'],
      ['', ''],
    ]);
  });

  it('traduce los errores a { code } con su estado, sin borrar la cookie', async () => {
    const cases = [
      ['INVALID_CREDENTIALS', HttpStatus.UNAUTHORIZED],
      ['INVALID_SESSION', HttpStatus.UNAUTHORIZED],
      ['NO_TENANT_ACCESS', HttpStatus.FORBIDDEN],
    ] as const;
    for (const [code, status] of cases) {
      const { controller, cookies, res, req } = setup({
        refresh: async () => {
          throw new UserAuthError(code, 'motivo interno con ids');
        },
      });
      await expect(
        httpError(controller.refresh(req('x'), res)),
      ).resolves.toEqual({ status, body: { code } });
      expect(cookies).toHaveLength(0);
    }
  });

  it('activate responde 400 con el código; otros errores pasan tal cual', async () => {
    const { controller, req } = setup({
      activate: async (token: string) => {
        if (token === 'roto') throw new Error('base caída');
        throw new UserAuthError('ACTIVATION_INVALID', 'Enlace usado');
      },
    });
    await expect(
      httpError(controller.activate(req(), { token: 't', password: 'p' })),
    ).resolves.toEqual({
      status: HttpStatus.BAD_REQUEST,
      body: { code: 'ACTIVATION_INVALID' },
    });
    await expect(
      controller.activate(req(), { token: 'roto', password: 'p' }),
    ).rejects.toThrow('base caída');
  });

  it('logout revoca la sesión de la cookie y la borra', async () => {
    const { controller, calls, cookies, res, req } = setup({
      logout: async () => undefined,
    });
    await controller.logout(req('vigente'), res);
    expect(calls[0].args).toEqual(['vigente']);
    expect(cookies).toEqual([
      {
        name: REFRESH_COOKIE,
        options: {
          httpOnly: true,
          secure: true,
          sameSite: 'strict',
          path: '/api/auth',
        },
      },
    ]);
  });

  it('rechaza lo que no es application/json (formularios de otro sitio)', async () => {
    const { controller, calls, res, req } = setup({
      login: async () => result(false),
      logout: async () => undefined,
    });
    const form = req('vigente', 'application/x-www-form-urlencoded');
    await expect(
      httpError(controller.login(form, res, { email: 'a', password: 'b' })),
    ).resolves.toMatchObject({ status: HttpStatus.UNSUPPORTED_MEDIA_TYPE });
    await expect(
      httpError(controller.logout(form, res)),
    ).resolves.toMatchObject({ status: HttpStatus.UNSUPPORTED_MEDIA_TYPE });
    expect(calls).toHaveLength(0);
  });
});
