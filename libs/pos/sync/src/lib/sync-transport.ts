import type {
  SyncPullResponse,
  SyncPushRequest,
  SyncPushResponse,
} from '@mt-pos/shared-contracts';
import {
  type FetchLike,
  type GraphqlEndpoint,
  graphqlRequest,
  SyncTransportError,
} from './graphql-client';
import type { SyncPuller } from './sync-pull';

export { SyncTransportError, type FetchLike };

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
 * Quien entrega el token de la caja (`DeviceSession`). `invalidate` descarta
 * el token guardado cuando el servidor lo rechaza, para pedir otro.
 */
export interface AccessTokenProvider {
  accessToken(): Promise<string>;
  invalidate(): void;
}

const SYNC_PUSH_MUTATION = `mutation SyncPush($input: SyncPushInput!) {
  syncPush(input: $input) {
    serverTime
    serverProtocolMin
    results { eventId status error }
    lastReceivedSeq
  }
}`;

const SYNC_PULL_QUERY = `query SyncPull($input: SyncPullInput!) {
  syncPull(input: $input) {
    serverTime
    toVersion
    hasMore
    changes { version entity entityId data }
    lastReceivedSeq
  }
}`;

const SERVER_INFO_QUERY = `query SyncServerInfo {
  syncServerInfo { serverTime serverProtocolMin }
}`;

/**
 * Transporte GraphQL contra `syncPush`, `syncPull` y `syncServerInfo` del
 * backend. `syncPush` y `syncPull` llevan el token de la caja; si el servidor lo rechaza (venció
 * antes de lo previsto, llaves rotadas), pide otro y reintenta una vez.
 * `syncServerInfo` es pública: el reloj se mide aunque la caja no tenga token.
 */
export function createGraphqlSyncTransport(
  options: GraphqlEndpoint & {
    readonly auth?: AccessTokenProvider;
    readonly headers?: Record<string, string>;
  },
): SyncTransport & SyncPuller {
  const { auth, headers = {} } = options;

  async function authorized<T>(
    query: string,
    variables: Record<string, unknown>,
    field: string,
  ): Promise<T> {
    if (!auth)
      return graphqlRequest<T>(options, query, variables, field, headers);
    for (let attempt = 1; ; attempt++) {
      const token = await auth.accessToken();
      try {
        return await graphqlRequest<T>(options, query, variables, field, {
          ...headers,
          authorization: `Bearer ${token}`,
        });
      } catch (error) {
        if (
          attempt === 1 &&
          error instanceof SyncTransportError &&
          error.code === 'UNAUTHENTICATED'
        ) {
          auth.invalidate();
          continue;
        }
        throw error;
      }
    }
  }

  return {
    push: (input) =>
      authorized<SyncPushResponse>(SYNC_PUSH_MUTATION, { input }, 'syncPush'),
    pull: (input) =>
      authorized<SyncPullResponse>(SYNC_PULL_QUERY, { input }, 'syncPull'),
    serverInfo: () =>
      graphqlRequest<SyncServerInfo>(
        options,
        SERVER_INFO_QUERY,
        {},
        'syncServerInfo',
        headers,
      ),
  };
}
