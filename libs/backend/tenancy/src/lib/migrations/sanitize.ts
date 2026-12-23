/**
 * Limpia la salida de Prisma antes de guardarla o mostrarla (regla 13).
 * `prisma migrate deploy` imprime el host y la base (`at "ep-...neon.tech"`),
 * y un error de conexión puede traer la URL completa.
 */

const URL_PATTERN = /postgres(?:ql)?:\/\/[^\s"'`]+/gi;
// Host entre comillas ("ep-xxx.us-east-2.aws.neon.tech", "localhost:5432"). Solo
// textos con punto o `localhost`: un nombre de migración entre comillas se conserva.
const QUOTED_HOST =
  /(["'`])(?:[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+|localhost)(?::\d+)?\1/g;
const BARE_HOST =
  /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:neon\.tech|neon\.build|aws\.com|azure\.com)(?::\d+)?\b/gi;
// `pg` da errores como `connect ECONNREFUSED 52.1.2.3:5432`, sin URL.
const IPV4 = /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g;
const PRISMA_CODE = /\bP\d{4}\b/;
const MAX_LENGTH = 500;

export function redactConnectionDetails(text: string): string {
  return text
    .replace(URL_PATTERN, '<url>')
    .replace(BARE_HOST, '<host>')
    .replace(QUOTED_HOST, '$1<host>$1')
    .replace(IPV4, '<host>');
}

/** Código de Prisma (`P1001`) de una salida, si hay. */
export function prismaErrorCode(output: string): string | undefined {
  return PRISMA_CODE.exec(output)?.[0];
}

/**
 * Resumen corto para `MigrationRunTenant.error`: el código y las líneas de
 * error, sin URLs ni hosts.
 */
export function summarizeFailure(output: string): string {
  const lines = redactConnectionDetails(output)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line &&
        !line.startsWith('Loaded Prisma config') &&
        !line.startsWith('Prisma schema loaded') &&
        !line.startsWith('Datasource'),
    );
  const relevant = lines.filter((line) => /error|P\d{4}|fall|fail/i.test(line));
  const text = (relevant.length ? relevant : lines).join(' | ');
  return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH - 1)}…` : text;
}
