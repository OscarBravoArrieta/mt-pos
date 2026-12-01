import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import type { SyncPushResponse } from '@mt-pos/shared-contracts';
import {
  SyncPushInput,
  SyncPushResultObject,
  SyncServerInfo,
} from './graphql/sync-push.types';
import { SERVER_PROTOCOL_MIN, SyncPushService } from './sync-push.service';

@Resolver()
export class SyncResolver {
  constructor(private readonly sync: SyncPushService) {}

  /** Hora del servidor y protocolo mínimo: la caja compara su reloj antes de vender. */
  @Query(() => SyncServerInfo)
  syncServerInfo(): SyncServerInfo {
    return {
      serverTime: new Date().toISOString(),
      serverProtocolMin: SERVER_PROTOCOL_MIN,
    };
  }

  /** Recibe un lote del outbox de una caja (docs/arquitectura.md §2). */
  @Mutation(() => SyncPushResultObject)
  syncPush(
    @Args('input', { type: () => SyncPushInput }) input: SyncPushInput,
  ): Promise<SyncPushResponse> {
    return this.sync.push(input);
  }
}
