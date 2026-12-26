import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthThrottlerGuard } from './auth-throttler.guard';
import { MeResolver } from './me.resolver';

/**
 * Login de app-admin en `/api/auth/*` y las consultas `me` y `roles`.
 * Requiere en la app `TenancyModule` y `AuthzModule` (globales),
 * `ThrottlerModule.forRoot` y `cookie-parser` (main.ts).
 */
@Module({
  controllers: [AuthController],
  providers: [AuthThrottlerGuard, MeResolver],
})
export class AuthModule {}
