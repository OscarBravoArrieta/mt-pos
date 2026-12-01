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
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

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
}): SyncTransport {
  async function request<T>(
    query: string,
    variables: Record<string, unknown>,
    field: string,
  ): Promise<T> {
    let response: Awaited<ReturnType<FetchLike>>;
    try {
      response = await options.fetch(options.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...options.headers },
        body: JSON.stringify({ query, variables }),
      });
    } catch {
      throw new SyncTransportError(
        'network',
        'Sin conexión con el servidor de sync',
      );
    }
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
