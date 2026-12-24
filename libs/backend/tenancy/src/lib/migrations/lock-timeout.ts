/**
 * `lock_timeout` para las conexiones con que Prisma migra (regla 12;
 * docs/specs/tenancy.md, «Tope de espera por bloqueos»).
 *
 * Un `ALTER TABLE` que espera el bloqueo de una tabla ocupada (una transacción
 * larga abierta) deja en fila detrás de él a todas las lecturas y escrituras
 * de esa tabla: el push de ventas, el sync de las cajas. Con el tope, la
 * migración se rinde a los 10 s: Postgres la revierte entera y el tenant queda
 * `FAILED` (Prisma la marca fallida, P3009; se reintenta tras
 * `prisma migrate resolve --rolled-back <migración>`).
 *
 * Lo usan los dos `prisma.config.ts` (tenant y plano de control), así que lo
 * heredan el job `migrate-tenants`, `migrate-control-plane` y cualquier
 * `prisma migrate` a mano. El backend en ejecución no pasa por aquí.
 *
 * Va como parámetro `options` de la URL (`-c lock_timeout=…`), que el motor
 * de Prisma pasa a Postgres al conectar. Sin módulos externos: lo carga el
 * cargador de configuración de Prisma.
 */
export const MIGRATION_LOCK_TIMEOUT = '10s';

/**
 * Devuelve la URL con `-c lock_timeout=…` en `options`, conservando lo que ya
 * traiga. Si la URL ya fija `lock_timeout`, la deja igual (quien lo fijó
 * decide). `undefined` sigue siendo `undefined`: sin URL, `validate` y
 * `generate` funcionan igual.
 */
export function withMigrationLockTimeout(
  databaseUrl: string | undefined,
  timeout: string = MIGRATION_LOCK_TIMEOUT,
): string | undefined {
  if (!databaseUrl) return undefined;
  const url = new URL(databaseUrl);
  const current = url.searchParams.get('options') ?? '';
  if (/\block_timeout\b/.test(current)) return databaseUrl;
  const option = `-c lock_timeout=${timeout}`;
  url.searchParams.set('options', current ? `${current} ${option}` : option);
  return url.toString();
}
