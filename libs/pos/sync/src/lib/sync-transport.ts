import type {
  SyncPushRequest,
  SyncPushResponse,
} from '@mt-pos/shared-contracts';

/** Hora del servidor y protocolo mínimo (consulta `syncServerInfo`). */
export interface SyncServerInfo {
  readonly serverTime: string;
  readonly serverProtocolMin: number;
}

/**
 * Puerto de red del worker de sync. Lo implementa `createGraphqlSyncTransport`
 * (o un doble en las pruebas). Solo lo usa el worker, nunca el camino de la
 * venta (regla 1).
 */
export interface SyncTransport {
  push(request: SyncPushRequest): Promise<SyncPushResponse>;
  /** Latido: hora del servidor, para medir el reloj aunque no haya eventos. */
  serverInfo(): Promise<SyncServerInfo>;
}

/**
 * - `network`: no se llegó al servidor (sin red). La caja queda offline.
 * - `server`: el servidor respondió con error (HTTP, GraphQL, versión). Hay
 *   red: no se marca contingencia; se registra para soporte.
 * En los dos casos los eventos quedan en SENT y se reenvían.
 */
export class SyncTransportError extends Error {
  override readonly name = 'SyncTransportError';
  constructor(
    readonly kind: 'network' | 'server',
    message: string,
  ) {
    super(message);
  }
}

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
const DEFAULT_TIMEOUT_MS = 30_000;

const SYNC_PUSH_MUTATION = `mutation SyncPush($input: SyncPushInput!) {
  syncPush(input: $input) {
    serverTime
    serverProtocolMin
    results { eventId status error }
  }
}`;

const SERVER_INFO_QUERY = `query SyncServerInfo {
  syncServerInfo { serverTime serverProtocolMin }
}`;

/** Transporte GraphQL contra `syncPush` y `syncServerInfo` del backend. */
export function createGraphqlSyncTransport(options: {
  readonly url: string;
  readonly fetch: FetchLike;
  readonly headers?: Record<string, string>;
  /**
   * Tiempo máximo de cada petición (30 s por defecto). Al vencer se aborta y
   * cuenta como falla de red: los eventos quedan en SENT y se reenvían, y el
   * worker no queda bloqueado esperando una respuesta que no llegará.
   */
  readonly timeoutMs?: number;
}): SyncTransport {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function request<T>(
    query: string,
    variables: Record<string, unknown>,
    field: string,
  ): Promise<T> {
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
    try {
      const pending = options.fetch(options.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...options.headers },
        body: JSON.stringify({ query, variables }),
        signal: controller?.signal,
      });
      pending.catch(() => undefined);
      response = await Promise.race([pending, timeout]);
    } catch (error) {
      host.clearTimeout(timer);
      if (error instanceof SyncTransportError) throw error;
      throw new SyncTransportError(
        'network',
        'Sin conexión con el servidor de sync',
      );
    }
    host.clearTimeout(timer);
    if (!response.ok) {
      throw new SyncTransportError(
        'server',
        `El servidor de sync respondió ${response.status}`,
      );
    }
    const body = (await response.json()) as {
      data?: Record<string, T | undefined>;
    };
    const data = body.data?.[field];
    if (!data) {
      throw new SyncTransportError('server', `Respuesta de ${field} sin datos`);
    }
    return data;
  }

  return {
    push: (input) =>
      request<SyncPushResponse>(SYNC_PUSH_MUTATION, { input }, 'syncPush'),
    serverInfo: () =>
      request<SyncServerInfo>(SERVER_INFO_QUERY, {}, 'syncServerInfo'),
  };
}
