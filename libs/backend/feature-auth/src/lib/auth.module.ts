import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthThrottlerGuard } from './auth-throttler.guard';
import { GqlThrottlerGuard } from '@mt-pos/backend-authz';
import { MeResolver } from './me.resolver';
import { PinResolver } from './pin.resolver';

/**
 * Login de app-admin en `/api/auth/*`, las consultas `me` y `roles`, y el PIN
 * de la caja (`setMyPin`, `resetUserPin`).
 * Requiere en la app `TenancyModule` y `AuthzModule` (globales),
 * `ThrottlerModule.forRoot` y `cookie-parser` (main.ts).
 */
@Module({
  controllers: [AuthController],
  providers: [AuthThrottlerGuard, GqlThrottlerGuard, MeResolver, PinResolver],
})
export class AuthModule {}
