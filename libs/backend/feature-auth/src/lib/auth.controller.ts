import {
  Body,
  Controller,
  HttpCode,
  HttpException,
  HttpStatus,
  Logger,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  type AuthResult,
  Public,
  UserAuthError,
  UserAuthService,
} from '@mt-pos/backend-tenancy';
import type {
  ActivateRequest,
  AuthSession,
  LoginRequest,
  SelectTenantRequest,
  UserAuthErrorBody,
  UserAuthErrorCode,
} from '@mt-pos/shared-contracts';
import type { Request, Response } from 'express';
import {
  AUTH_THROTTLE_TTL_MS,
  AuthThrottlerGuard,
} from './auth-throttler.guard';
import {
  clearRefreshCookieOptions,
  REFRESH_COOKIE,
  refreshCookieOptions,
} from './refresh-cookie';

const STATUS: Record<UserAuthErrorCode, HttpStatus> = {
  INVALID_CREDENTIALS: HttpStatus.UNAUTHORIZED,
  INVALID_SESSION: HttpStatus.UNAUTHORIZED,
  NO_TENANT_ACCESS: HttpStatus.FORBIDDEN,
  ACTIVATION_INVALID: HttpStatus.BAD_REQUEST,
  WEAK_PASSWORD: HttpStatus.BAD_REQUEST,
  TOO_MANY_REQUESTS: HttpStatus.TOO_MANY_REQUESTS,
};

const limit = (perMinute: number) =>
  Throttle({ default: { limit: perMinute, ttl: AUTH_THROTTLE_TTL_MS } });

/**
 * Login de app-admin (docs/arquitectura.md §5, «Login de app-admin»).
 * Contrato en `@mt-pos/shared-contracts` (`user-auth.ts`). Son públicas: con
 * ellas la persona consigue el token que piden las demás operaciones.
 *
 * Solo aceptan `Content-Type: application/json`: un formulario de otro sitio
 * no puede enviarlo sin preflight de CORS (defensa contra CSRF además de
 * `SameSite=Strict`). Por eso `refresh` y `logout` también llevan cuerpo
 * (`{}`): Express no reconoce el tipo de una petición sin cuerpo.
 */
@Public()
@UseGuards(AuthThrottlerGuard)
@Controller('auth')
export class AuthController {
  private readonly logger = new Logger(AuthController.name);

  constructor(private readonly auth: UserAuthService) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @limit(10)
  login(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: Partial<LoginRequest> | undefined,
  ): Promise<AuthSession> {
    return this.respond(req, res, () =>
      this.auth.login({
        email: body?.email as string,
        password: body?.password as string,
        keepLoggedIn: body?.keepLoggedIn === true,
      }),
    );
  }

  @Post('select-tenant')
  @HttpCode(HttpStatus.OK)
  @limit(30)
  selectTenant(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: Partial<SelectTenantRequest> | undefined,
  ): Promise<AuthSession> {
    return this.respond(req, res, () =>
      this.auth.selectTenant(
        refreshTokenOf(req),
        typeof body?.tenantId === 'string' ? body.tenantId : '',
      ),
    );
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @limit(60)
  refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthSession> {
    return this.respond(req, res, () => this.auth.refresh(refreshTokenOf(req)));
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @limit(30)
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    requireJson(req);
    await this.auth.logout(refreshTokenOf(req));
    res.clearCookie(REFRESH_COOKIE, clearRefreshCookieOptions());
  }

  @Post('activate')
  @HttpCode(HttpStatus.NO_CONTENT)
  @limit(10)
  async activate(
    @Req() req: Request,
    @Body() body: Partial<ActivateRequest> | undefined,
  ): Promise<void> {
    requireJson(req);
    try {
      await this.auth.activate(body?.token as string, body?.password as string);
    } catch (error) {
      throw this.mapped(error);
    }
  }

  /**
   * Pone la cookie nueva y entrega la sesión. En un error no borra la cookie:
   * en dos pestañas que refrescan a la vez, la que pierde borraría la cookie
   * nueva que acaba de recibir la otra.
   */
  private async respond(
    req: Request,
    res: Response,
    action: () => Promise<AuthResult>,
  ): Promise<AuthSession> {
    requireJson(req);
    try {
      const { session, refresh } = await action();
      res.cookie(
        REFRESH_COOKIE,
        refresh.token,
        refreshCookieOptions(refresh, new Date()),
      );
      return session;
    } catch (error) {
      throw this.mapped(error);
    }
  }

  /** Al navegador solo le llega `{ code }`; el motivo queda en el log. */
  private mapped(error: unknown): unknown {
    if (!(error instanceof UserAuthError)) return error;
    this.logger.warn(`Login rechazado (${error.code}): ${error.reason}`);
    const body: UserAuthErrorBody = { code: error.code };
    return new HttpException(body, STATUS[error.code]);
  }
}

function refreshTokenOf(req: Request): string {
  const cookies = (req as Request & { cookies?: Record<string, unknown> })
    .cookies;
  const value = cookies?.[REFRESH_COOKIE];
  return typeof value === 'string' ? value : '';
}

function requireJson(req: Request): void {
  if (!req.is('application/json')) {
    throw new HttpException(
      'Se espera application/json',
      HttpStatus.UNSUPPORTED_MEDIA_TYPE,
    );
  }
}
