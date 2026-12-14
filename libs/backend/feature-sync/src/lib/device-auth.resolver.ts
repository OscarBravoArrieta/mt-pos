import { Logger, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Args, Mutation, Resolver } from '@nestjs/graphql';
import {
  DeviceAuthError,
  DeviceAuthService,
  Public,
} from '@mt-pos/backend-tenancy';
import type {
  DevicePairingResponse,
  DeviceTokenResponse,
} from '@mt-pos/shared-contracts';
import { GraphQLError } from 'graphql';
import {
  DevicePairingInput,
  DevicePairingResultObject,
  DeviceTokenInput,
  DeviceTokenResultObject,
} from './graphql/device-auth.types';
import { GQL_THROTTLE_TTL_MS, GqlThrottlerGuard } from '@mt-pos/backend-authz';

const limit = (perMinute: number) =>
  Throttle({ default: { limit: perMinute, ttl: GQL_THROTTLE_TTL_MS } });

/**
 * Emparejamiento y token de la caja (docs/arquitectura.md §5). Son públicas:
 * con ellas la caja consigue el token que piden las demás operaciones.
 * Límite de intentos por IP: varias cajas de una tienda comparten IP, por eso
 * `deviceToken` tolera más que `pairDevice` (código de 8 caracteres).
 */
@UseGuards(GqlThrottlerGuard)
@Resolver()
export class DeviceAuthResolver {
  private readonly logger = new Logger(DeviceAuthResolver.name);

  constructor(private readonly auth: DeviceAuthService) {}

  /** Canjea el código de `pair-device`. El secreto se entrega una sola vez. */
  @Public()
  @limit(10)
  @Mutation(() => DevicePairingResultObject)
  pairDevice(
    @Args('input', { type: () => DevicePairingInput })
    input: DevicePairingInput,
  ): Promise<DevicePairingResponse> {
    if (input.terminalId && input.lastLocalSeq == null) {
      // Caja de una versión anterior: se empareja sin verificar que su base
      // esté al día (regla 12). Cuando todas envíen el dato, será obligatorio.
      this.logger.warn(
        `Emparejamiento sin lastLocalSeq (${logSafe(input.terminalId)}, versión ${logSafe(input.appVersion)}): base local sin verificar`,
      );
    }
    return this.guarded(() => this.auth.pair(input));
  }

  /** Cambia el secreto del dispositivo por un token de 15 minutos. */
  @Public()
  @limit(60)
  @Mutation(() => DeviceTokenResultObject)
  deviceToken(
    @Args('input', { type: () => DeviceTokenInput }) input: DeviceTokenInput,
  ): Promise<DeviceTokenResponse> {
    return this.guarded(() => this.auth.issueToken(input));
  }

  /** Al cliente solo le llega el código; el motivo queda en el log. */
  private async guarded<T>(action: () => Promise<T>): Promise<T> {
    try {
      return await action();
    } catch (error) {
      if (error instanceof DeviceAuthError) {
        this.logger.warn(`Autenticación de caja rechazada: ${error.reason}`);
        throw new GraphQLError('No se pudo autenticar la caja', {
          extensions: { code: error.code },
        });
      }
      throw error;
    }
  }
}

/** Valor del cliente para el log: una línea, sin pasar de 64 caracteres. */
function logSafe(value: unknown): string {
  return String(value)
    .replace(/[\r\n\t]/g, ' ')
    .slice(0, 64);
}
