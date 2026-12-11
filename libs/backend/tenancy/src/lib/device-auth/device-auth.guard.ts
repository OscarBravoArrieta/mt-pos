import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  Logger,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ClsService } from 'nestjs-cls';
import { TENANT_ID_KEY } from '../tenant-connection';
import { DeviceAuthError, DeviceAuthService } from './device-auth.service';

/** Clave del dispositivo de la petición en el contexto (nestjs-cls). */
export const DEVICE_ID_KEY = 'deviceId';

const PUBLIC_KEY = 'mt-pos:public';

/**
 * Marca un resolver o controlador como público: no exige token. Solo para lo
 * que no toca datos de un tenant (hora del servidor, emparejar, pedir token).
 */
export const Public = (): MethodDecorator & ClassDecorator =>
  SetMetadata(PUBLIC_KEY, true);

interface HttpRequestLike {
  readonly headers?: Readonly<Record<string, string | string[] | undefined>>;
}

/**
 * Guard global (docs/arquitectura.md §5, paso 2): valida el JWT de la caja y
 * pone el tenant y el dispositivo en nestjs-cls (regla 8). Todo exige token
 * salvo lo marcado con `@Public()`.
 */
@Injectable()
export class DeviceAuthGuard implements CanActivate {
  private readonly logger = new Logger(DeviceAuthGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly cls: ClsService,
    private readonly auth: DeviceAuthService,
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
      const claims = await this.auth.verifyAccessToken(token);
      this.cls.set(TENANT_ID_KEY, claims.tenantId);
      this.cls.set(DEVICE_ID_KEY, claims.deviceId);
      return true;
    } catch (error) {
      if (error instanceof DeviceAuthError) {
        this.logger.debug(`Token rechazado: ${error.reason}`);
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
  return new UnauthorizedException('Token de dispositivo inválido o vencido');
}
