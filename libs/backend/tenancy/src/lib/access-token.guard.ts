import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  Logger,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ClsService } from 'nestjs-cls';
import { AccessTokenSigner, InvalidAccessTokenError } from './access-token';
import { TENANT_ID_KEY } from './tenant-connection';

/** Clave del dispositivo de la petición en el contexto (solo token de caja). */
export const DEVICE_ID_KEY = 'deviceId';
/** `User.id` en la base del tenant (solo token de usuario). */
export const USER_ID_KEY = 'userId';
/** `PlatformUser.id` en el plano de control (solo token de usuario). */
export const PLATFORM_USER_ID_KEY = 'platformUserId';

/** Instancia única del firmador de tokens de acceso (caja y usuarios). */
export const ACCESS_TOKEN_SIGNER = Symbol('ACCESS_TOKEN_SIGNER');

const PUBLIC_KEY = 'mt-pos:public';

/**
 * Marca un resolver o controlador como público: no exige token. Solo para lo
 * que no toca datos de un tenant (hora del servidor, emparejar, pedir token,
 * ingresar).
 */
export const Public = (): MethodDecorator & ClassDecorator =>
  SetMetadata(PUBLIC_KEY, true);

interface HttpRequestLike {
  readonly headers?: Readonly<Record<string, string | string[] | undefined>>;
}

/**
 * Guard global (docs/arquitectura.md §5): valida el JWT de la caja o el de
 * una persona en app-admin y pone el tenant en nestjs-cls (regla 8), junto con
 * `DEVICE_ID_KEY` o `USER_ID_KEY`/`PLATFORM_USER_ID_KEY`. Lo que solo acepta
 * cajas (el sync) lo comprueba con `DEVICE_ID_KEY`. Todo exige token salvo lo
 * marcado con `@Public()`.
 */
@Injectable()
export class AccessTokenGuard implements CanActivate {
  private readonly logger = new Logger(AccessTokenGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly cls: ClsService,
    @Inject(ACCESS_TOKEN_SIGNER) private readonly signer: AccessTokenSigner,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const token = bearerToken(requestOf(context));
    if (!token) throw unauthenticated();
    try {
      const claims = await this.signer.verifyAny(token);
      this.cls.set(TENANT_ID_KEY, claims.tenantId);
      if (claims.kind === 'device') {
        this.cls.set(DEVICE_ID_KEY, claims.deviceId);
      } else {
        this.cls.set(USER_ID_KEY, claims.userId);
        this.cls.set(PLATFORM_USER_ID_KEY, claims.platformUserId);
      }
      return true;
    } catch (error) {
      if (error instanceof InvalidAccessTokenError) {
        this.logger.debug(`Token rechazado: ${error.message}`);
        throw unauthenticated();
      }
      throw error;
    }
  }
}

/** HTTP o GraphQL (en GraphQL, el tercer argumento es el contexto con `req`). */
function requestOf(context: ExecutionContext): HttpRequestLike | undefined {
  if (context.getType<string>() === 'graphql') {
    return (context.getArgByIndex(2) as { req?: HttpRequestLike } | undefined)
      ?.req;
  }
  return context.switchToHttp().getRequest<HttpRequestLike>();
}

function bearerToken(request: HttpRequestLike | undefined): string | null {
  const header = request?.headers?.['authorization'];
  const value = Array.isArray(header) ? header[0] : header;
  const match = value ? /^Bearer\s+(\S+)$/i.exec(value) : null;
  return match ? match[1] : null;
}

function unauthenticated(): UnauthorizedException {
  // GraphQL lo entrega con extensions.code = UNAUTHENTICATED.
  return new UnauthorizedException('Token de acceso inválido o vencido');
}
