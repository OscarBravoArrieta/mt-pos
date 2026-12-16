import { type ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { GraphQLError } from 'graphql';

/** Ventana de los límites de intentos: un minuto. */
export const GQL_THROTTLE_TTL_MS = 60_000;

/**
 * Límite de intentos por IP para mutaciones de GraphQL que prueban un
 * secreto (`pairDevice`, `deviceToken`, `setMyPin`). En GraphQL la petición
 * está en el contexto (tercer argumento); responde
 * `extensions.code = TOO_MANY_REQUESTS`.
 */
@Injectable()
export class GqlThrottlerGuard extends ThrottlerGuard {
  protected override getRequestResponse(context: ExecutionContext): {
    req: Record<string, unknown>;
    res: Record<string, unknown>;
  } {
    if (context.getType<string>() !== 'graphql') {
      return super.getRequestResponse(context);
    }
    const ctx = context.getArgByIndex(2) as
      | { req?: Record<string, unknown>; res?: Record<string, unknown> }
      | undefined;
    // Sin `res` no hay cabeceras X-RateLimit, pero el límite se aplica igual.
    return { req: ctx?.req ?? {}, res: ctx?.res ?? {} };
  }

  protected override async throwThrottlingException(): Promise<void> {
    throw new GraphQLError('Demasiados intentos; espere un minuto', {
      extensions: { code: 'TOO_MANY_REQUESTS' },
    });
  }
}
