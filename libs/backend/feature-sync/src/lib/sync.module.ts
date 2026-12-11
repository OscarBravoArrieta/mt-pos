import { Module } from '@nestjs/common';
import { DeviceAuthResolver } from './device-auth.resolver';
import { SYNC_EVENT_HANDLERS } from './event-handler';
import { SaleCompletedHandler } from './handlers/sale-completed.handler';
import { SyncResolver } from './sync.resolver';
import { SyncPushService } from './sync-push.service';

/**
 * Sincronización caja → nube. Requiere `TenancyModule` (global) en la app.
 * Para un evento nuevo: skill .claude/skills/nuevo-evento-sync.
 */
@Module({
  providers: [
    SyncPushService,
    SyncResolver,
    DeviceAuthResolver,
    {
      provide: SYNC_EVENT_HANDLERS,
      useFactory: () => [new SaleCompletedHandler()],
    },
  ],
})
export class SyncModule {}
