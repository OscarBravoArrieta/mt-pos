/**
 * Cliente de la API v2 de Neon para el alta de tenants. Solo esta librería
 * habla con Neon (regla 7). Docs: https://neon.com/docs/reference/api
 *
 * Regla 13: la llave viaja solo en el encabezado; las cadenas de conexión que
 * devuelve la API se usan en memoria y los errores se limpian antes de salir.
 *
 * Comprobado con una llave de organización (9 dic 2026): `GET /projects/count`
 * funciona; `GET /users/me` (el único que da `projects_limit`) responde
 * "not allowed for organization API keys". Por eso el límite del plan es
 * configuración (`NEON_PROJECTS_LIMIT`).
 */
import { redactConnectionDetails } from '../migrations/sanitize';

const API = 'https://console.neon.tech/api/v2';

export interface NeonProjectRef {
  readonly id: string;
  readonly name: string;
  /** Rama por defecto (solo al crear). */
  readonly branchId?: string;
}

export interface CreateNeonProject {
  readonly name: string;
  readonly regionId: string;
  readonly minComputeUnits: number;
  readonly maxComputeUnits: number;
}

/** Lo que el alta necesita de Neon; el job depende de esto, no del cliente HTTP. */
export interface NeonProjects {
  countProjects(): Promise<number>;
  findProjectByName(name: string): Promise<NeonProjectRef | null>;
  createProject(options: CreateNeonProject): Promise<NeonProjectRef>;
  waitForOperations(projectId: string): Promise<void>;
  /** `pooled`: PgBouncer de Neon (la app); sin pooler, migraciones. */
  connectionUri(projectId: string, pooled: boolean): Promise<string>;
}

export class NeonApiError extends Error {
  override readonly name = 'NeonApiError';
  constructor(
    readonly status: number,
    /** `code` del cuerpo de error de Neon, si vino. */
    readonly code: string | undefined,
    message: string,
  ) {
    super(message);
  }

  /** Neon no deja crear más proyectos en la organización (422). */
  get isProjectsLimit(): boolean {
    return (
      this.status === 422 &&
      (this.code === 'PROJECTS_LIMIT_EXCEEDED' ||
        /projects? limit/i.test(this.message))
    );
  }
}

export interface NeonClientOptions {
  readonly apiKey: string;
  readonly fetch?: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Tope de espera de las operaciones de un proyecto nuevo. Por defecto 5 min. */
  readonly operationsTimeoutMs?: number;
}

interface Operation {
  readonly status: string;
  readonly action: string;
}

export class NeonClient implements NeonProjects {
  readonly #apiKey: string;
  readonly #fetch: typeof fetch;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #operationsTimeoutMs: number;

  constructor(options: NeonClientOptions) {
    if (!options.apiKey.trim()) {
      throw new Error('Falta NEON_API_KEY (ver .env.example)');
    }
    this.#apiKey = options.apiKey;
    this.#fetch = options.fetch ?? fetch;
    this.#sleep =
      options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.#operationsTimeoutMs = options.operationsTimeoutMs ?? 300_000;
  }

  async countProjects(): Promise<number> {
    const { count } = await this.call<{ count: number }>(
      'GET',
      '/projects/count',
    );
    if (!Number.isInteger(count)) {
      throw new NeonApiError(200, undefined, 'Neon no devolvió el conteo');
    }
    return count;
  }

  async findProjectByName(name: string): Promise<NeonProjectRef | null> {
    let cursor: string | undefined;
    for (;;) {
      const query = new URLSearchParams({ limit: '400', search: name });
      if (cursor) query.set('cursor', cursor);
      const page = await this.call<{
        projects: { id: string; name: string }[];
        pagination?: { cursor?: string };
      }>('GET', `/projects?${query}`);
      // `search` es parcial y también busca por id: se exige el nombre exacto.
      const match = page.projects.find((p) => p.name === name);
      if (match) return { id: match.id, name: match.name };
      const next = page.pagination?.cursor;
      if (!page.projects.length || !next || next === cursor) return null;
      cursor = next;
    }
  }

  async createProject(options: CreateNeonProject): Promise<NeonProjectRef> {
    // La respuesta trae `connection_uris` con contraseña: se descarta.
    const created = await this.call<{
      project: { id: string; name: string };
      branch?: { id: string };
    }>('POST', '/projects', {
      project: {
        name: options.name,
        region_id: options.regionId,
        pg_version: 18,
        default_endpoint_settings: {
          autoscaling_limit_min_cu: options.minComputeUnits,
          autoscaling_limit_max_cu: options.maxComputeUnits,
        },
      },
    });
    return {
      id: created.project.id,
      name: created.project.name,
      branchId: created.branch?.id,
    };
  }

  async waitForOperations(projectId: string): Promise<void> {
    const start = Date.now();
    for (;;) {
      const { operations } = await this.call<{ operations: Operation[] }>(
        'GET',
        `/projects/${encodeURIComponent(projectId)}/operations?limit=20`,
      );
      const failed = operations.find((o) => o.status === 'failed');
      if (failed) {
        throw new NeonApiError(
          200,
          undefined,
          `La operación ${failed.action} falló en el proyecto ${projectId}`,
        );
      }
      if (
        operations.every(
          (o) => o.status === 'finished' || o.status === 'skipped',
        )
      ) {
        return;
      }
      if (Date.now() - start > this.#operationsTimeoutMs) {
        throw new NeonApiError(
          200,
          undefined,
          `Las operaciones del proyecto ${projectId} no terminaron en ${Math.round(this.#operationsTimeoutMs / 1000)} s`,
        );
      }
      await this.#sleep(1000);
    }
  }

  async connectionUri(projectId: string, pooled: boolean): Promise<string> {
    const query = new URLSearchParams({
      database_name: 'neondb',
      role_name: 'neondb_owner',
      pooled: String(pooled),
    });
    const { uri } = await this.call<{ uri: string }>(
      'GET',
      `/projects/${encodeURIComponent(projectId)}/connection_uri?${query}`,
    );
    return uri;
  }

  /**
   * Petición con reintentos: 429 (límite de peticiones) y 423 (el proyecto
   * tiene una operación en curso) se reintentan con espera creciente.
   */
  private async call<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const response = await this.#fetch(`${API}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.#apiKey}`,
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if ((response.status === 429 || response.status === 423) && attempt < 8) {
        await this.#sleep(Math.min(1000 * 2 ** attempt, 20_000));
        continue;
      }
      const text = await response.text();
      if (!response.ok) throw apiError(response.status, method, path, text);
      return (text ? JSON.parse(text) : {}) as T;
    }
  }
}

/** Error limpio: sin URLs, hosts ni contraseñas del cuerpo. */
function apiError(
  status: number,
  method: string,
  path: string,
  text: string,
): NeonApiError {
  let code: string | undefined;
  let detail = text;
  try {
    const parsed = JSON.parse(text) as { code?: unknown; message?: unknown };
    if (typeof parsed.code === 'string' && parsed.code) code = parsed.code;
    if (typeof parsed.message === 'string') detail = parsed.message;
  } catch {
    // Cuerpo que no es JSON: se usa el texto, limpio.
  }
  const clean = redactConnectionDetails(detail)
    .replace(/"password"\s*:\s*"[^"]*"/g, '"password":"<oculta>"')
    .slice(0, 300);
  const route = `${method} ${path.split('?')[0]}`;
  return new NeonApiError(
    status,
    code,
    `Neon ${status}${code ? ` ${code}` : ''} en ${route}: ${clean}`,
  );
}
