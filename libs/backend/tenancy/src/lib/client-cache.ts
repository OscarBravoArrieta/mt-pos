/**
 * Caché LRU de clientes de base de datos por tenant, con tope.
 *
 * Cada `PrismaClient` ocupa unos 7 MB y abre su propio pool. Con 200 o más en
 * un proceso aparecen fallos de autenticación (`08P01`), según
 * `docs/pruebas-de-concepto/neon.md`. Al pasar el tope, el cliente usado hace
 * más tiempo sale del caché.
 *
 * Quien pidió un cliente puede seguir usándolo un rato (una petición en curso),
 * así que el desalojado no se cierra enseguida: se cierra pasado un margen de
 * gracia. Si su tenant vuelve a pedirlo dentro del margen, se reutiliza en vez
 * de crear otro.
 */

export interface ClientCacheOptions {
  /** Clientes abiertos como máximo, sin contar los que esperan su cierre. */
  readonly maxClients: number;
  /** Cuánto espera un cliente desalojado antes de cerrarse. */
  readonly evictionGraceMs: number;
}

/**
 * Con 1 GB por réplica caben unos 150 tenants activos (`arquitectura.md` §5).
 * 30 s cubren de sobra una petición o una transacción de sync.
 */
export const DEFAULT_CLIENT_CACHE_OPTIONS: ClientCacheOptions = {
  maxClients: 150,
  evictionGraceMs: 30_000,
};

export interface ClientCacheHooks<T> {
  /** Crea el cliente de un tenant. */
  readonly create: (key: string) => Promise<T>;
  /** Cierra un cliente. */
  readonly dispose: (client: T) => Promise<void>;
  /** Un cierre falló. El caché sigue funcionando. */
  readonly onDisposeError?: (key: string, error: unknown) => void;
}

interface Retiring<T> {
  readonly client: Promise<T>;
  readonly timer: ReturnType<typeof setTimeout>;
}

export class ClientCache<T> {
  // El orden de inserción de un Map es el orden de uso: el primero es el más viejo.
  private readonly active = new Map<string, Promise<T>>();
  private readonly retiring = new Map<string, Retiring<T>>();
  private closed = false;

  constructor(
    private readonly options: ClientCacheOptions,
    private readonly hooks: ClientCacheHooks<T>,
  ) {
    validateClientCacheOptions(options);
  }

  get(key: string): Promise<T> {
    if (this.closed) {
      return Promise.reject(new Error('El caché de clientes ya se cerró'));
    }
    const cached = this.active.get(key);
    if (cached) {
      this.touch(key, cached);
      return cached;
    }
    const client = this.revive(key) ?? this.create(key);
    this.active.set(key, client);
    this.evictOverflow();
    return client;
  }

  /** Para pruebas y métricas. */
  stats(): { readonly active: number; readonly retiring: number } {
    return { active: this.active.size, retiring: this.retiring.size };
  }

  /** Cierra todos los clientes, también los que esperaban su margen. */
  async close(): Promise<void> {
    this.closed = true;
    const clients = [...this.active.entries()];
    for (const [key, { client, timer }] of this.retiring) {
      clearTimeout(timer);
      clients.push([key, client]);
    }
    this.active.clear();
    this.retiring.clear();
    await Promise.all(
      clients.map(([key, client]) => this.dispose(key, client)),
    );
  }

  private touch(key: string, client: Promise<T>): void {
    this.active.delete(key);
    this.active.set(key, client);
  }

  private revive(key: string): Promise<T> | undefined {
    const retiring = this.retiring.get(key);
    if (!retiring) return undefined;
    clearTimeout(retiring.timer);
    this.retiring.delete(key);
    return retiring.client;
  }

  private create(key: string): Promise<T> {
    // `then` convierte un error síncrono de `create` en una promesa rechazada.
    const client = Promise.resolve().then(() => this.hooks.create(key));
    // Una creación fallida no se queda en el caché: el siguiente pedido reintenta.
    client.catch(() => {
      if (this.active.get(key) === client) this.active.delete(key);
    });
    return client;
  }

  private evictOverflow(): void {
    while (this.active.size > this.options.maxClients) {
      const [oldest, client] = this.active.entries().next().value as [
        string,
        Promise<T>,
      ];
      this.active.delete(oldest);
      this.retire(oldest, client);
    }
  }

  private retire(key: string, client: Promise<T>): void {
    const timer = setTimeout(() => {
      this.retiring.delete(key);
      void this.dispose(key, client);
    }, this.options.evictionGraceMs);
    // El margen no mantiene vivo el proceso al apagarse.
    timer.unref?.();
    this.retiring.set(key, { client, timer });
  }

  private async dispose(key: string, client: Promise<T>): Promise<void> {
    let resolved: T;
    try {
      resolved = await client;
    } catch {
      return; // nunca se creó: no hay nada que cerrar
    }
    try {
      await this.hooks.dispose(resolved);
    } catch (error) {
      this.hooks.onDisposeError?.(key, error);
    }
  }
}

export function validateClientCacheOptions(options: ClientCacheOptions): void {
  if (!Number.isInteger(options.maxClients) || options.maxClients < 1) {
    throw new RangeError(
      `maxClients debe ser un entero mayor que 0: ${options.maxClients}`,
    );
  }
  if (
    !Number.isInteger(options.evictionGraceMs) ||
    options.evictionGraceMs < 0
  ) {
    throw new RangeError(
      `evictionGraceMs debe ser un entero no negativo: ${options.evictionGraceMs}`,
    );
  }
}

/**
 * Lee el tope del entorno: `TENANT_MAX_CLIENTS` y
 * `TENANT_CLIENT_EVICTION_GRACE_MS`. Un valor inválido detiene el arranque
 * en vez de quedar sin tope.
 */
export function clientCacheOptionsFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): ClientCacheOptions {
  const read = (name: string, fallback: number): number => {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    if (!/^\d+$/.test(raw)) {
      throw new RangeError(`${name} debe ser un entero: "${raw}"`);
    }
    return Number(raw);
  };
  const options = {
    maxClients: read(
      'TENANT_MAX_CLIENTS',
      DEFAULT_CLIENT_CACHE_OPTIONS.maxClients,
    ),
    evictionGraceMs: read(
      'TENANT_CLIENT_EVICTION_GRACE_MS',
      DEFAULT_CLIENT_CACHE_OPTIONS.evictionGraceMs,
    ),
  };
  validateClientCacheOptions(options);
  return options;
}
