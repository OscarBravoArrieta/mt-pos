import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthThrottlerGuard } from './auth-throttler.guard';

/**
 * Login de app-admin en `/api/auth/*`. Requiere en la app `TenancyModule`
 * (global, da `UserAuthService`), `ThrottlerModule.forRoot` y
 * `cookie-parser` (main.ts).
 */
@Module({
  controllers: [AuthController],
  providers: [AuthThrottlerGuard],
})
export class AuthModule {}
