/**
 * Petición GraphQL de la caja hacia el backend, con tiempo máximo. La usan el
 * transporte de sync y la autenticación del dispositivo; nunca la venta
 * (regla 1).
 */

/**
 * - `network`: no se llegó al servidor (sin red). La caja queda offline.
 * - `server`: el servidor respondió con error (HTTP, GraphQL, versión). Hay
 *   red: no se marca contingencia; se registra para soporte.
 * - `auth`: el servidor rechazó la identidad de la caja (token o secreto). Hay
 *   red; `code` dice si basta pedir otro token o hay que emparejar de nuevo.
 * En todos los casos los eventos quedan en SENT y se reenvían.
 */
export class SyncTransportError extends Error {
  override readonly name = 'SyncTransportError';
  constructor(
    readonly kind: 'network' | 'server' | 'auth',
    message: string,
    /** `extensions.code` de GraphQL, si vino (p. ej. `UNAUTHENTICATED`). */
    readonly code?: string,
  ) {
    super(message);
  }
}

/**
 * Códigos de GraphQL que significan «el servidor no acepta a esta caja
 * ahora»: su identidad no sirve o su comercio está suspendido
 * (`TENANT_SUSPENDED`). Hay red: no se marca offline.
 */
const AUTH_CODES: ReadonlySet<string> = new Set([
  'UNAUTHENTICATED',
  'DEVICE_AUTH_FAILED',
  'PAIRING_CODE_INVALID',
  'LOCAL_DATA_STALE',
  'FORBIDDEN',
  'TENANT_SUSPENDED',
]);

/**
 * Lo mínimo de `fetch` que usa el transporte. Existe en Node, Electron y el
 * WebView, pero el código agnóstico no carga tipos de DOM: se inyecta.
 */
export type FetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    /** AbortSignal del entorno; corta la petición al vencer el tiempo. */
    signal?: unknown;
  },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

// AbortController y temporizadores existen en Node, Electron y el WebView,
// pero el código agnóstico no carga tipos de DOM ni de Node.
interface HostAbortController {
  readonly signal: unknown;
  abort(): void;
}
const host = globalThis as unknown as {
  AbortController?: new () => HostAbortController;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
};

/** Tiempo máximo por petición, por defecto: una conexión medio abierta no cuelga el worker. */
export const DEFAULT_TIMEOUT_MS = 30_000;

export interface GraphqlEndpoint {
  readonly url: string;
  readonly fetch: FetchLike;
  /**
   * Tiempo máximo de cada petición (30 s por defecto). Al vencer se aborta y
   * cuenta como falla de red: los eventos quedan en SENT y se reenvían.
   */
  readonly timeoutMs?: number;
}

interface GraphqlBody<T> {
  readonly data?: Record<string, T | null | undefined> | null;
  readonly errors?: readonly {
    readonly message?: string;
    readonly extensions?: { readonly code?: unknown };
  }[];
}

/** Ejecuta una operación y devuelve `data[field]`, o lanza `SyncTransportError`. */
export async function graphqlRequest<T>(
  endpoint: GraphqlEndpoint,
  query: string,
  variables: Record<string, unknown>,
  field: string,
  headers: Record<string, string> = {},
): Promise<T> {
  const timeoutMs = endpoint.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = host.AbortController
    ? new host.AbortController()
    : undefined;
  let timer: unknown;
  const timeout = new Promise<never>((_, reject) => {
    timer = host.setTimeout(() => {
      controller?.abort();
      reject(
        new SyncTransportError(
          'network',
          `El servidor de sync no respondió en ${timeoutMs} ms`,
        ),
      );
    }, timeoutMs);
  });
  let response: Awaited<ReturnType<FetchLike>>;
  let body: GraphqlBody<T> | undefined;
  try {
    const pending = endpoint.fetch(endpoint.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ query, variables }),
      signal: controller?.signal,
    });
    pending.catch(() => undefined);
    response = await Promise.race([pending, timeout]);
    // Apollo responde los errores de GraphQL con cuerpo JSON, aun con 4xx.
    body = (await response.json().catch(() => undefined)) as
      GraphqlBody<T> | undefined;
  } catch (error) {
    host.clearTimeout(timer);
    if (error instanceof SyncTransportError) throw error;
    throw new SyncTransportError(
      'network',
      'Sin conexión con el servidor de sync',
    );
  }
  host.clearTimeout(timer);

  const code = body?.errors
    ?.map((e) => e.extensions?.code)
    .find((c): c is string => typeof c === 'string');
  if (code && AUTH_CODES.has(code)) {
    throw new SyncTransportError(
      'auth',
      `El servidor rechazó la identidad de la caja (${code})`,
      code,
    );
  }
  if (!response.ok) {
    throw new SyncTransportError(
      'server',
      `El servidor de sync respondió ${response.status}`,
      code,
    );
  }
  const data = body?.data?.[field];
  if (!data) {
    throw new SyncTransportError(
      'server',
      `Respuesta de ${field} sin datos`,
      code,
    );
  }
  return data;
}
