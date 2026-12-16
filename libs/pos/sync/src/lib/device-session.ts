/**
 * Identidad de la caja ante el backend (docs/arquitectura.md §5). Solo la usa
 * el worker de sync: la venta no pide token ni red (regla 1). El cajero entra
 * con su PIN local, que no pasa por aquí.
 *
 * - `pairDevice`: canjea el código de `pair-device` y guarda la credencial.
 * - `DeviceSession`: cambia el secreto por un token de 15 minutos y lo
 *   renueva antes de que venza. El token vive solo en memoria.
 */
import type {
  DevicePairingResponse,
  DevicePlatform,
  DeviceTokenResponse,
} from '@mt-pos/shared-contracts';
import {
  type GraphqlEndpoint,
  graphqlRequest,
  SyncTransportError,
} from './graphql-client';
import type { LocalDatabase } from './local-database';
import { lastLocalSeqIn } from './stale-base';
import {
  type AccessTokenProvider,
  hasCapability,
  SERVER_INFO_QUERY,
  type SyncServerInfo,
} from './sync-transport';

/** Lo que la caja guarda al emparejarse. El secreto nunca va en claro a disco. */
export interface DeviceCredential {
  /** Id de la terminal: el `terminalId` de los eventos de sync. */
  readonly deviceId: string;
  readonly tenantId: string;
  readonly deviceSecret: string;
}

/**
 * Puerto del almacén cifrado de la credencial. Lo implementa cada envoltorio
 * con el almacén del sistema: Electron `safeStorage` (DPAPI en Windows) y,
 * en Android, el Keystore.
 */
export interface DeviceCredentialStore {
  /** `null` si la caja no está emparejada. */
  load(): Promise<DeviceCredential | null>;
  save(credential: DeviceCredential): Promise<void>;
  /** Olvida la credencial (el servidor la rechazó: hay que emparejar de nuevo). */
  clear(): Promise<void>;
}

const PAIR_DEVICE_MUTATION = `mutation PairDevice($input: DevicePairingInput!) {
  pairDevice(input: $input) { deviceId tenantId deviceSecret }
}`;

const DEVICE_TOKEN_MUTATION = `mutation DeviceToken($input: DeviceTokenInput!) {
  deviceToken(input: $input) { accessToken expiresAt }
}`;

/**
 * Empareja la caja con el código que dio el comando `pair-device` y guarda la
 * credencial. Requiere red. Si el código no sirve (vencido, usado, mal
 * escrito, de otra terminal) lanza `SyncTransportError` de tipo `auth` con
 * `code = 'PAIRING_CODE_INVALID'`.
 *
 * La terminal se lee de la base local (`terminal_config`), nunca de quien
 * llama, y viaja al servidor:
 * - Con base enrolada, el servidor rechaza, sin gastarlo, un código de otra
 *   terminal.
 * - Sin base (caja nueva o que la perdió), un código de `--replace` se
 *   rechaza: reusar la terminal reiniciaría `local_seq` y los consecutivos
 *   DIAN. Esa caja se enrola como terminal nueva (docs/arquitectura.md §2).
 * - Con base enrolada viaja también su último `local_seq`. Si va atrás de lo
 *   que el servidor ya recibió de esa terminal (copia vieja de la base, disco
 *   clonado), el servidor rechaza el código, sin gastarlo, con
 *   `code = 'LOCAL_DATA_STALE'`. Solo se envía si el servidor anuncia
 *   `pairingLastLocalSeq` en `syncServerInfo`: un backend anterior rechazaría
 *   el campo y la caja no podría emparejarse.
 */
export async function pairDevice(options: {
  readonly endpoint: GraphqlEndpoint;
  readonly store: DeviceCredentialStore;
  /** Base local de la caja, para leer su terminal. */
  readonly db: LocalDatabase;
  readonly code: string;
  readonly platform: DevicePlatform;
  readonly appVersion: string;
}): Promise<DeviceCredential> {
  const { endpoint, store, db, code, platform, appVersion } = options;
  const terminalId = await readLocalTerminalId(db);
  const lastLocalSeq =
    terminalId !== undefined &&
    (await serverAccepts(endpoint, 'pairingLastLocalSeq'))
      ? await readLastLocalSeq(db)
      : undefined;
  const paired = await graphqlRequest<DevicePairingResponse>(
    endpoint,
    PAIR_DEVICE_MUTATION,
    { input: { code, platform, appVersion, terminalId, lastLocalSeq } },
    'pairDevice',
  );
  if (terminalId !== undefined && paired.deviceId !== terminalId) {
    // Un servidor viejo que ignore `terminalId`: no se guarda una credencial
    // con la que la caja nunca podría enviar su outbox.
    throw new SyncTransportError(
      'auth',
      'El código es de otra terminal',
      'PAIRING_CODE_INVALID',
    );
  }
  const credential: DeviceCredential = {
    deviceId: paired.deviceId,
    tenantId: paired.tenantId,
    deviceSecret: paired.deviceSecret,
  };
  await store.save(credential);
  return credential;
}

/** `terminal_config.terminal_id`, o `undefined` si la base no está enrolada. */
async function readLocalTerminalId(
  db: LocalDatabase,
): Promise<string | undefined> {
  const [row] = await db.transaction((tx) =>
    tx.query<{ terminal_id: string }>(
      'SELECT terminal_id FROM terminal_config WHERE id = 1',
      [],
    ),
  );
  return row?.terminal_id ?? undefined;
}

/** ¿El servidor anuncia esa capacidad? `syncServerInfo` es pública. */
async function serverAccepts(
  endpoint: GraphqlEndpoint,
  capability: 'pairingLastLocalSeq',
): Promise<boolean> {
  const info = await graphqlRequest<SyncServerInfo>(
    endpoint,
    SERVER_INFO_QUERY,
    {},
    'syncServerInfo',
  );
  return hasCapability(info, capability);
}

/** Último `local_seq` que asignó la caja (ver `lastLocalSeqIn`). */
function readLastLocalSeq(db: LocalDatabase): Promise<number> {
  return db.transaction((tx) => lastLocalSeqIn(tx));
}

export interface DeviceSessionOptions {
  readonly endpoint: GraphqlEndpoint;
  readonly store: DeviceCredentialStore;
  readonly appVersion: string;
  /** Reloj del dispositivo, inyectado para poder probar. */
  readonly now: () => Date;
  /** Se renueva el token cuando le queda menos que esto (60 s por defecto). */
  readonly refreshMarginMs?: number;
}

/**
 * Token de acceso de la caja para el worker de sync.
 *
 * - Sin credencial: `SyncTransportError('auth', …, 'NOT_PAIRED')`.
 * - Secreto rechazado (`DEVICE_AUTH_FAILED`: caja revocada, reemplazada o
 *   tenant cancelado): borra la credencial y la caja debe emparejarse de nuevo.
 *   Los eventos quedan en el outbox; nada se pierde.
 * - Sin red: `SyncTransportError('network')`, igual que el envío.
 */
export class DeviceSession implements AccessTokenProvider {
  private cached: { token: string; expiresAtMs: number } | null = null;
  private pending: Promise<string> | null = null;
  private readonly refreshMarginMs: number;

  constructor(private readonly options: DeviceSessionOptions) {
    this.refreshMarginMs = options.refreshMarginMs ?? 60_000;
  }

  /** Token vigente; si falta o está por vencer, pide otro (uno a la vez). */
  accessToken(): Promise<string> {
    const nowMs = this.options.now().getTime();
    if (this.cached && this.cached.expiresAtMs - this.refreshMarginMs > nowMs) {
      return Promise.resolve(this.cached.token);
    }
    this.pending ??= this.requestToken().finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  invalidate(): void {
    this.cached = null;
  }

  private async requestToken(): Promise<string> {
    const credential = await this.options.store.load();
    if (!credential) {
      throw new SyncTransportError(
        'auth',
        'La caja no está emparejada',
        'NOT_PAIRED',
      );
    }
    let response: DeviceTokenResponse;
    try {
      response = await graphqlRequest<DeviceTokenResponse>(
        this.options.endpoint,
        DEVICE_TOKEN_MUTATION,
        {
          input: {
            deviceId: credential.deviceId,
            deviceSecret: credential.deviceSecret,
            appVersion: this.options.appVersion,
          },
        },
        'deviceToken',
      );
    } catch (error) {
      if (
        error instanceof SyncTransportError &&
        error.code === 'DEVICE_AUTH_FAILED'
      ) {
        this.cached = null;
        // Solo si sigue siendo la rechazada: si entretanto la caja se emparejó
        // de nuevo, la credencial nueva se conserva.
        const current = await this.options.store.load();
        if (current?.deviceSecret === credential.deviceSecret) {
          await this.options.store.clear();
        }
      }
      throw error;
    }
    const expiresAtMs = Date.parse(response.expiresAt);
    this.cached = {
      token: response.accessToken,
      // Si la fecha no se puede leer, se usa una sola vez.
      expiresAtMs: Number.isNaN(expiresAtMs) ? 0 : expiresAtMs,
    };
    return response.accessToken;
  }
}
