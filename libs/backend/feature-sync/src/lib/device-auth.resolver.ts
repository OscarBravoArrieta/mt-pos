import { Logger } from '@nestjs/common';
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

/**
 * Emparejamiento y token de la caja (docs/arquitectura.md §5). Son públicas:
 * con ellas la caja consigue el token que piden las demás operaciones.
 */
@Resolver()
export class DeviceAuthResolver {
  private readonly logger = new Logger(DeviceAuthResolver.name);

  constructor(private readonly auth: DeviceAuthService) {}

  /** Canjea el código de `pair-device`. El secreto se entrega una sola vez. */
  @Public()
  @Mutation(() => DevicePairingResultObject)
  pairDevice(
    @Args('input', { type: () => DevicePairingInput })
    input: DevicePairingInput,
  ): Promise<DevicePairingResponse> {
    return this.guarded(() => this.auth.pair(input));
  }

  /** Cambia el secreto del dispositivo por un token de 15 minutos. */
  @Public()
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
