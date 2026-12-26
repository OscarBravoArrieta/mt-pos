/**
 * This is not a production server yet!
 * This is only a minimal backend to get started.
 */

import { existsSync } from 'node:fs';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { AppModule } from './app/app.module';
import { allowedOrigins, trustProxyHops } from './http-config';

// En desarrollo, las variables salen del .env de la raíz (ignorado por git).
// En producción las inyecta el entorno; nunca van en el repo (regla 13).
if (existsSync('.env')) process.loadEnvFile('.env');

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // Detrás de un balanceador, `req.ip` (límite de intentos) sale de
  // X-Forwarded-For solo para los saltos de confianza.
  const hops = trustProxyHops(process.env);
  if (hops > 0) app.set('trust proxy', hops);
  // Cookie del refresh token de app-admin (/api/auth/*).
  app.use(cookieParser());
  // app-admin en otro origen (en desarrollo va por el proxy de Angular).
  const origins = allowedOrigins(process.env);
  if (origins.length > 0) {
    app.enableCors({ origin: origins, credentials: true });
  }
  const globalPrefix = 'api';
  app.setGlobalPrefix(globalPrefix);
  const port = process.env.PORT || 3000;
  await app.listen(port);
  // Set when Nx waits for this server to be ready
  if (process.env.NX_READY_SIGNAL_SOCKET) {
    try {
      // Function keeps TypeScript and bundlers from rewriting or bundling the import
      const load = new Function('s', 'return import(s)') as (
        s: string,
      ) => Promise<{ emitReadySignal(server: unknown): boolean }>;
      (await load('@nx/js/ready-signal')).emitReadySignal(app.getHttpServer());
    } catch {
      // @nx/js isn't installed
    }
  }
  Logger.log(
    `🚀 Application is running on: http://localhost:${port}/${globalPrefix}`,
  );
}

bootstrap();
