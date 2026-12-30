import { Module } from '@nestjs/common';
import { DeviceAuthResolver } from './device-auth.resolver';
import { GqlThrottlerGuard } from '@mt-pos/backend-authz';
import { SYNC_EVENT_HANDLERS } from './event-handler';
import { CashMovementRecordedHandler } from './handlers/cash-movement-recorded.handler';
import {
  ShiftClosedHandler,
  ShiftOpenedHandler,
} from './handlers/cash-shift.handlers';
import { DrawerOpenedHandler } from './handlers/drawer-opened.handler';
import { SaleCompletedHandler } from './handlers/sale-completed.handler';
import { SyncResolver } from './sync.resolver';
import { SyncPullService } from './sync-pull.service';
import { SyncPushService } from './sync-push.service';

/**
 * Sincronización caja ↔ nube: syncPush (eventos) y syncPull (datos maestros). Requiere en la app `TenancyModule` (global) y
 * `ThrottlerModule.forRoot` (límite de intentos de `pairDevice`/`deviceToken`).
 * Para un evento nuevo: skill .claude/skills/nuevo-evento-sync.
 */
@Module({
  providers: [
    SyncPushService,
    SyncPullService,
    SyncResolver,
    DeviceAuthResolver,
    GqlThrottlerGuard,
    {
      provide: SYNC_EVENT_HANDLERS,
      useFactory: () => [
        new SaleCompletedHandler(),
        new DrawerOpenedHandler(),
        new ShiftOpenedHandler(),
        new ShiftClosedHandler(),
        new CashMovementRecordedHandler(),
      ],
    },
  ],
})
export class SyncModule {}
