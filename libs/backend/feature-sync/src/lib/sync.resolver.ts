import { ForbiddenException } from '@nestjs/common';
import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import { DEVICE_ID_KEY, Public } from '@mt-pos/backend-tenancy';
import type {
  SyncPullResponse,
  SyncPushResponse,
} from '@mt-pos/shared-contracts';
import { ClsService } from 'nestjs-cls';
import {
  SyncPushInput,
  SyncPushResultObject,
  SyncServerInfo,
} from './graphql/sync-push.types';
import { SyncPullInput, SyncPullResultObject } from './graphql/sync-pull.types';
import { SyncPullService } from './sync-pull.service';
import { SERVER_PROTOCOL_MIN, SyncPushService } from './sync-push.service';

@Resolver()
export class SyncResolver {
  constructor(
    private readonly sync: SyncPushService,
    private readonly cls: ClsService,
    private readonly pullService: SyncPullService,
  ) {}

  /**
   * Hora del servidor y protocolo mínimo: la caja compara su reloj antes de
   * vender. Pública: no toca datos de ningún tenant.
   */
  @Public()
  @Query(() => SyncServerInfo)
  syncServerInfo(): SyncServerInfo {
    return {
      serverTime: new Date().toISOString(),
      serverProtocolMin: SERVER_PROTOCOL_MIN,
    };
  }

  /**
   * Recibe un lote del outbox de una caja (docs/arquitectura.md §2). Exige el
   * token de la caja, y la caja solo envía lo de su propia terminal.
   */
  @Mutation(() => SyncPushResultObject)
  syncPush(
    @Args('input', { type: () => SyncPushInput }) input: SyncPushInput,
  ): Promise<SyncPushResponse> {
    if (input.terminalId !== this.cls.get<string>(DEVICE_ID_KEY)) {
      throw new ForbiddenException(
        'El lote es de otra terminal que la del token',
      );
    }
    return this.sync.push(input);
  }

  /**
   * Cambios de datos maestros para la caja desde su última versión
   * (docs/arquitectura.md §2). Exige el token, y solo de su propia terminal.
   */
  @Query(() => SyncPullResultObject)
  syncPull(
    @Args('input', { type: () => SyncPullInput }) input: SyncPullInput,
  ): Promise<SyncPullResponse> {
    if (input.terminalId !== this.cls.get<string>(DEVICE_ID_KEY)) {
      throw new ForbiddenException(
        'La consulta es de otra terminal que la del token',
      );
    }
    return this.pullService.pull(input);
  }
}
