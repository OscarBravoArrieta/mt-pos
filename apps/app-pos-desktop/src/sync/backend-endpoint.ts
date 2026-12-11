/**
 * A qué servidor habla la caja. La interfaz nunca lo sabe (docs/arquitectura.md §5).
 *
 * - En desarrollo (sin instalador): `POS_BACKEND_URL`, p. ej.
 *   `http://localhost:3000/api/graphql`.
 * - Instalada: `backend.json` en la carpeta de datos de la caja,
 *   `{ "graphqlUrl": "https://api.ejemplo.co/api/graphql" }`. Una variable de
 *   entorno no puede redirigir una caja instalada.
 *
 * Solo HTTPS, salvo `localhost` (desarrollo): el token y el secreto de la caja
 * viajan en esas peticiones.
 */
import { existsSync, readFileSync } from 'node:fs';

export class BackendConfigError extends Error {
  override readonly name = 'BackendConfigError';
}

export function resolveGraphqlUrl(options: {
  readonly isPackaged: boolean;
  readonly envUrl: string | undefined;
  readonly configFile: string;
}): URL | null {
  const raw = options.isPackaged
    ? readConfigFile(options.configFile)
    : options.envUrl?.trim() || readConfigFile(options.configFile);
  return raw ? validate(raw) : null;
}

function readConfigFile(file: string): string | null {
  if (!existsSync(file)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new BackendConfigError('backend.json no es JSON válido');
  }
  const url = (parsed as { graphqlUrl?: unknown } | null)?.graphqlUrl;
  if (typeof url !== 'string' || !url.trim()) {
    throw new BackendConfigError('backend.json no tiene graphqlUrl');
  }
  return url.trim();
}

function validate(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BackendConfigError('La URL del servidor no es válida');
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new BackendConfigError(
      'La URL del servidor debe ser HTTPS (HTTP solo en localhost)',
    );
  }
  if (url.username || url.password) {
    throw new BackendConfigError('La URL del servidor no lleva credenciales');
  }
  return url;
}
