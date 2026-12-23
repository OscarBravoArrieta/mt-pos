/**
 * Revisión de datos después de migrar un tenant (docs/specs/tenancy.md,
 * «Migraciones a cientos de bases»).
 *
 * Una migración expand no corrige datos viejos que violan una regla nueva:
 * fallar detendría la oleada, y corregirlos a ciegas puede ser peor (dos
 * cajas que ya numeraron). Los avisos de Postgres (`RAISE WARNING`) no salen
 * de `prisma migrate deploy`, así que el job vuelve a buscar esos casos con
 * estas consultas y los registra en `MigrationRunTenant.reviewFindings`.
 *
 * Un hallazgo se da por revisado cerrando lo que señala (`active = false`):
 * así no vuelve a salir en cada corrida y los nuevos no se pierden.
 *
 * Cada consulta devuelve una fila por hallazgo, con una columna `detail` sin
 * datos personales ni de conexión (ids y números).
 */
export interface TenantDataCheck {
  /** Qué se halló, para el registro. */
  readonly title: string;
  readonly sql: string;
}

/**
 * Tope de hallazgos por consulta: el registro no debe crecer sin límite. Van
 * primero los más nuevos (ids UUIDv7); si se llega al tope, una línea más lo
 * dice.
 */
export const REVIEW_LIMIT = 20;

export const TENANT_DATA_CHECKS: readonly TenantDataCheck[] = [
  {
    // Migración 20261223120000_numbering_range_fixed: el trigger impide
    // solapes nuevos; estos son de antes.
    title: 'Rangos DIAN solapados (pudieron repetir consecutivos)',
    sql: `
      SELECT a."documentType" || ' ' || a."prefix" || ': ' || a."id" || ' (' ||
             a."rangeFrom" || '-' || a."rangeTo" || ') y ' || b."id" || ' (' ||
             b."rangeFrom" || '-' || b."rangeTo" || ')' AS detail
        FROM "NumberingRange" a
        JOIN "NumberingRange" b
          ON a."documentType" = b."documentType"
         AND upper(btrim(a."prefix")) = upper(btrim(b."prefix"))
         AND a."id" < b."id"
         AND a."rangeFrom" <= b."rangeTo"
         AND b."rangeFrom" <= a."rangeTo"
         -- Revisado = los dos cerrados (active = false).
         AND (a."active" OR b."active")
       ORDER BY b."id" DESC, a."id" DESC
       LIMIT ${REVIEW_LIMIT}`,
  },
  {
    // Su terminal se borró antes de la llave RESTRICT: la caja pudo vender
    // sin red con él y esas ventas aún no llegan.
    title: 'Rangos DIAN que perdieron su terminal (no reasignar)',
    sql: `
      SELECT r."documentType" || ' ' || r."prefix" || ': ' || r."id" || ' (' ||
             r."rangeFrom" || '-' || r."rangeTo" || ')' AS detail
        FROM "NumberingRange" r
       WHERE r."terminalId" IS NULL AND r."assignedAt" IS NOT NULL
         -- Revisado = cerrado (active = false).
         AND r."active"
       ORDER BY r."id" DESC
       LIMIT ${REVIEW_LIMIT}`,
  },
];

/** `«título»: detalle`, una línea por hallazgo. */
export function formatFinding(check: TenantDataCheck, detail: string): string {
  return `${check.title}: ${detail}`;
}

/** Las líneas de una consulta, con el aviso si llegó al tope. */
export function checkFindings(
  check: TenantDataCheck,
  details: readonly string[],
): string[] {
  const lines = details.map((detail) => formatFinding(check, detail));
  if (details.length >= REVIEW_LIMIT) {
    lines.push(`${check.title}: puede haber más (se listan ${REVIEW_LIMIT})`);
  }
  return lines;
}
