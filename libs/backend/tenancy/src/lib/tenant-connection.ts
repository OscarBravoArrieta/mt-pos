/**
 * Cómo se llega a la base de un cliente (tenant). Solo esta librería lo sabe
 * (CLAUDE.md, regla 7): ningún módulo de negocio ve URLs ni ids de Neon.
 *
 * Es una clase abstracta para servir de token de inyección en NestJS. Hoy la
 * implementa `EnvSingleTenantResolver` (un solo cliente de prueba). Después la
 * implementará un resolver que consulte el plano de control.
 */
export abstract class TenantConnectionResolver {
  /** URL de conexión (con pooler) de la base del cliente. Nunca se registra en logs. */
  abstract resolveDatabaseUrl(tenantId: string): Promise<string>;
}

/** Clave del tenant en el contexto de la petición (nestjs-cls, regla 8). */
export const TENANT_ID_KEY = 'tenantId';

/**
 * Fija `sslmode=verify-full`: verifica el certificado y el nombre del host.
 * `pg` hoy trata `require` como `verify-full`, pero su próxima versión mayor
 * le dará el sentido de libpq (cifra sin verificar el certificado); fijarlo
 * evita que una actualización debilite la conexión sin aviso.
 */
export function withVerifiedSsl(databaseUrl: string): string {
  const url = new URL(databaseUrl);
  url.searchParams.set('sslmode', 'verify-full');
  return url.toString();
}
