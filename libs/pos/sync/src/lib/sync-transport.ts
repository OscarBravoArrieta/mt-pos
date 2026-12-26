import type {
  SyncCapability,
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

/** Hora del servidor, protocolo mínimo y capacidades (`syncServerInfo`). */
export interface SyncServerInfo {
  readonly serverTime: string;
  readonly serverProtocolMin: number;
  /**
   * Capacidades que anuncia el servidor (`SYNC_CAPABILITIES`). Puede traer
   * texto que esta versión de la caja no conoce: se ignora.
   */
  readonly capabilities?: readonly string[];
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

/**
 * Campos opcionales de `syncPush`/`syncPull`, según lo que el servidor
 * anunció: un backend anterior rechazaría la consulta entera por un campo
 * que no conoce.
 */
interface OptionalFields {
  readonly lastReceivedSeq: boolean;
  readonly staleClearedAt: boolean;
}

const optionalFields = (fields: OptionalFields) =>
  (fields.lastReceivedSeq ? '\n    lastReceivedSeq' : '') +
  (fields.staleClearedAt ? '\n    staleClearedAt' : '');

const syncPushMutation = (fields: OptionalFields) =>
  `mutation SyncPush($input: SyncPushInput!) {
  syncPush(input: $input) {
    serverTime
    serverProtocolMin
    results { eventId status error }${optionalFields(fields)}
  }
}`;

const syncPullQuery = (fields: OptionalFields) =>
  `query SyncPull($input: SyncPullInput!) {
  syncPull(input: $input) {
    serverTime
    toVersion
    hasMore
    changes { version entity entityId data }${optionalFields(fields)}
  }
}`;

export const SERVER_INFO_QUERY = `query SyncServerInfo {
  syncServerInfo { serverTime serverProtocolMin capabilities }
}`;

/** ¿El servidor anunció esa capacidad? */
export function hasCapability(
  info: Pick<SyncServerInfo, 'capabilities'>,
  capability: SyncCapability,
): boolean {
  return info.capabilities?.includes(capability) ?? false;
}

/**
 * Transporte GraphQL contra `syncPush`, `syncPull` y `syncServerInfo` del
 * backend. `syncPush` y `syncPull` llevan el token de la caja; si el servidor lo rechaza (venció
 * antes de lo previsto, llaves rotadas), pide otro y reintenta una vez.
 * `syncServerInfo` es pública: el reloj se mide aunque la caja no tenga token.
 *
 * Guarda en memoria las capacidades del último `syncServerInfo` (el latido
 * corre antes de cada envío) y arma `syncPush`/`syncPull` con ellas. Mientras
 * no las conozca, no pide campos opcionales: así funciona contra un backend
 * anterior (docs/arquitectura.md §5, «Capacidades del servidor»).
 */
export function createGraphqlSyncTransport(
  options: GraphqlEndpoint & {
    readonly auth?: AccessTokenProvider;
    readonly headers?: Record<string, string>;
  },
): SyncTransport & SyncPuller {
  const { auth, headers = {} } = options;
  let capabilities: readonly string[] = [];
  const fields = (): OptionalFields => ({
    lastReceivedSeq: hasCapability({ capabilities }, 'lastReceivedSeq'),
    staleClearedAt: hasCapability({ capabilities }, 'staleBaseClearance'),
  });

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
      authorized<SyncPushResponse>(
        syncPushMutation(fields()),
        { input },
        'syncPush',
      ),
    pull: (input) =>
      authorized<SyncPullResponse>(
        syncPullQuery(fields()),
        { input },
        'syncPull',
      ),
    serverInfo: async () => {
      const info = await graphqlRequest<SyncServerInfo>(
        options,
        SERVER_INFO_QUERY,
        {},
        'syncServerInfo',
        headers,
      );
      capabilities = Array.isArray(info.capabilities)
        ? info.capabilities.filter((c) => typeof c === 'string')
        : [];
      return info;
    },
  };
}
