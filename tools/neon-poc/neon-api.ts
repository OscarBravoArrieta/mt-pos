// Cliente mínimo de la API de Neon (v2) para la prueba de concepto.
// Docs: https://neon.com/docs/reference/api
//
// Regla 13: las cadenas de conexión que devuelve la API se usan en memoria y
// nunca se escriben en disco ni en la consola. Los errores se limpian con
// `redact` antes de mostrarse.

const API = 'https://console.neon.tech/api/v2';

/** Quita URLs de Postgres y contraseñas de un texto antes de mostrarlo. */
export function redact(text: string): string {
  return text
    .replace(/postgres(ql)?:\/\/[^\s"']+/g, '<url>')
    .replace(/"password"\s*:\s*"[^"]*"/g, '"password":"<oculta>"');
}

export class NeonApiError extends Error {
  override readonly name = 'NeonApiError';
  constructor(
    readonly status: number,
    readonly path: string,
    body: string,
  ) {
    super(`Neon ${status} en ${path}: ${redact(body).slice(0, 400)}`);
  }
}

export interface NeonProject {
  readonly id: string;
  readonly name: string;
  readonly region_id: string;
  readonly created_at: string;
}

export interface NeonEndpoint {
  readonly id: string;
  readonly current_state: string; // 'active' | 'idle' | 'init'
  readonly suspend_timeout_seconds: number;
}

interface Operation {
  readonly id: string;
  readonly status: string; // 'scheduling' | 'running' | 'finished' | 'failed' | ...
  readonly action: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class NeonApi {
  constructor(private readonly apiKey: string) {}

  /**
   * Petición con reintentos: 429 (límite de 700 por minuto) y 423 (el proyecto
   * tiene una operación en curso) se reintentan con espera creciente.
   */
  private async call<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(`${API}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if ((response.status === 429 || response.status === 423) && attempt < 8) {
        await sleep(Math.min(1000 * 2 ** attempt, 20_000));
        continue;
      }
      const text = await response.text();
      if (!response.ok) throw new NeonApiError(response.status, path, text);
      return (text ? JSON.parse(text) : {}) as T;
    }
  }

  /** Crea un proyecto. Devuelve solo su id (las URLs de la respuesta se descartan). */
  async createProject(options: {
    readonly name: string;
    readonly regionId: string;
    /** Segundos sin actividad antes de suspender; solo en planes pagos. */
    readonly suspendTimeoutSeconds?: number;
  }): Promise<NeonProject> {
    const result = await this.call<{ project: NeonProject }>(
      'POST',
      '/projects',
      {
        project: {
          name: options.name,
          region_id: options.regionId,
          pg_version: 18,
          default_endpoint_settings: {
            autoscaling_limit_min_cu: 0.25,
            autoscaling_limit_max_cu: 0.25,
            ...(options.suspendTimeoutSeconds !== undefined
              ? { suspend_timeout_seconds: options.suspendTimeoutSeconds }
              : {}),
          },
        },
      },
    );
    return result.project;
  }

  /** Espera a que terminen las operaciones del proyecto (creación del cómputo). */
  async waitForOperations(projectId: string, timeoutMs = 300_000) {
    const start = Date.now();
    for (;;) {
      const { operations } = await this.call<{ operations: Operation[] }>(
        'GET',
        `/projects/${projectId}/operations?limit=20`,
      );
      const failed = operations.find((o) => o.status === 'failed');
      if (failed)
        throw new Error(`Operación ${failed.action} falló en ${projectId}`);
      if (
        operations.every(
          (o) => o.status === 'finished' || o.status === 'skipped',
        )
      ) {
        return;
      }
      if (Date.now() - start > timeoutMs) {
        throw new Error(
          `Operaciones de ${projectId} sin terminar en ${timeoutMs} ms`,
        );
      }
      await sleep(1000);
    }
  }

  /** Todos los proyectos cuyo nombre empieza por `prefix` (con paginación). */
  async listProjects(prefix: string): Promise<NeonProject[]> {
    const all: NeonProject[] = [];
    let cursor: string | undefined;
    for (;;) {
      const query = new URLSearchParams({ limit: '400', search: prefix });
      if (cursor) query.set('cursor', cursor);
      const page = await this.call<{
        projects: NeonProject[];
        pagination?: { cursor?: string };
      }>('GET', `/projects?${query}`);
      all.push(...page.projects);
      const next = page.pagination?.cursor;
      if (!page.projects.length || !next || next === cursor) break;
      cursor = next;
    }
    // `search` también busca por id: se filtra por nombre exacto del prefijo.
    return all.filter((p) => p.name.startsWith(prefix));
  }

  async endpoints(projectId: string): Promise<NeonEndpoint[]> {
    const { endpoints } = await this.call<{ endpoints: NeonEndpoint[] }>(
      'GET',
      `/projects/${projectId}/endpoints`,
    );
    return endpoints;
  }

  /**
   * URL de conexión de la base `neondb` con su rol dueño. `pooled` usa el
   * PgBouncer de Neon (la app); sin pooler, las migraciones. Solo en memoria.
   */
  async connectionUri(projectId: string, pooled: boolean): Promise<string> {
    const query = new URLSearchParams({
      database_name: 'neondb',
      role_name: 'neondb_owner',
      pooled: String(pooled),
    });
    const { uri } = await this.call<{ uri: string }>(
      'GET',
      `/projects/${projectId}/connection_uri?${query}`,
    );
    // Igual que withVerifiedSsl en libs/backend/tenancy: verifica certificado y host.
    const url = new URL(uri);
    url.searchParams.set('sslmode', 'verify-full');
    return url.toString();
  }

  async deleteProject(projectId: string): Promise<void> {
    await this.call('DELETE', `/projects/${projectId}`);
  }
}

/** Ejecuta `task` sobre cada elemento con a lo sumo `limit` en paralelo. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await task(items[index], index);
      }
    },
  );
  await Promise.all(workers);
  return results;
}
