/**
 * Configuración HTTP desde el entorno (ver .env.example):
 *
 * - `ADMIN_ORIGINS`: orígenes de app-admin separados por coma, con esquema y
 *   sin ruta (`https://admin.ejemplo.co`). Vacío: sin CORS (desarrollo con el
 *   proxy de Angular, mismo origen).
 * - `TRUST_PROXY_HOPS`: cuántos proxies de confianza hay delante (0 por
 *   defecto). Con un valor mayor que los reales, un cliente falsifica su IP
 *   con X-Forwarded-For y evade el límite de intentos.
 */
type Env = Readonly<Record<string, string | undefined>>;

export function allowedOrigins(env: Env): string[] {
  const raw = env['ADMIN_ORIGINS']?.trim();
  if (!raw) return [];
  return raw.split(',').map((entry) => {
    const origin = entry.trim();
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      throw new Error(`ADMIN_ORIGINS: "${origin}" no es un origen válido`);
    }
    if (
      !/^https?:$/.test(parsed.protocol) ||
      parsed.origin !== origin.replace(/\/$/, '')
    ) {
      throw new Error(
        `ADMIN_ORIGINS: "${origin}" debe ser esquema://host[:puerto], sin ruta`,
      );
    }
    return parsed.origin;
  });
}

export function trustProxyHops(env: Env): number {
  const raw = env['TRUST_PROXY_HOPS']?.trim();
  if (!raw) return 0;
  const hops = Number(raw);
  if (!Number.isInteger(hops) || hops < 0 || hops > 10) {
    throw new Error('TRUST_PROXY_HOPS debe ser un entero entre 0 y 10');
  }
  return hops;
}
