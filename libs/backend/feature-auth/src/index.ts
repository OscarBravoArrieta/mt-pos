// Login de app-admin: REST en /api/auth (docs/arquitectura.md §5).
export { AuthModule } from './lib/auth.module';
export { AUTH_THROTTLE_TTL_MS } from './lib/auth-throttler.guard';
export { REFRESH_COOKIE, REFRESH_COOKIE_PATH } from './lib/refresh-cookie';
