import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { UserAuthErrorBody } from '@mt-pos/shared-contracts';

/** Ventana de los límites de intentos: un minuto. */
export const AUTH_THROTTLE_TTL_MS = 60_000;

/**
 * Límite de intentos por IP para `/api/auth/*`. Responde 429 con el mismo
 * cuerpo `{ code }` que los demás errores del login. La IP sale de `req.ip`,
 * que respeta `TRUST_PROXY_HOPS` (main.ts).
 *
 * Los contadores viven en memoria de cada réplica: con varias réplicas el
 * límite efectivo se multiplica. Suficiente para el MVP; si crece, un
 * almacenamiento compartido (Redis) sin cambiar los límites.
 */
@Injectable()
export class AuthThrottlerGuard extends ThrottlerGuard {
  protected override async throwThrottlingException(): Promise<void> {
    const body: UserAuthErrorBody = { code: 'TOO_MANY_REQUESTS' };
    throw new HttpException(body, HttpStatus.TOO_MANY_REQUESTS);
  }
}
