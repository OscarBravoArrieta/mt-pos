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
import { BACKGROUND_TRANSACTION, type LocalDatabase } from './local-database';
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
 *
 * Tiene dos espacios: la credencial activa y la rechazada. Una credencial que
 * el servidor rechaza no se borra: se aparta como respaldo, por si el rechazo
 * vino de un backend mal configurado (docs/arquitectura.md §5). Las dos van
 * con el mismo cifrado (regla 13).
 *
 * Cada operación es atómica frente a las demás (la implementación las
 * serializa: ver `createSerialQueue`). Apartar y restaurar son condicionales
 * al secreto esperado, para que un emparejamiento simultáneo nunca pierda su
 * credencial nueva ni quede pisado por la vieja.
 */
export interface DeviceCredentialStore {
  /**
   * Credencial activa; `null` si la caja no está emparejada. Lanza si existe
   * pero no se puede leer: quien la usa la lee con `readCredential`.
   */
  load(): Promise<DeviceCredential | null>;
  /** Guarda la credencial activa y luego descarta la rechazada. */
  save(credential: DeviceCredential): Promise<void>;
  /**
   * Aparta la credencial activa como rechazada (el servidor negó su secreto:
   * hay que emparejar de nuevo), solo si su secreto sigue siendo
   * `expectedSecret`. Reemplaza una rechazada anterior.
   */
  reject(expectedSecret: string): Promise<void>;
  /**
   * Credencial rechazada, o `null`. Si no se puede leer, `null`: un respaldo
   * ilegible no sirve y no debe detener el sync.
   */
  loadRejected(): Promise<DeviceCredential | null>;
  /**
   * Vuelve a activar la rechazada (el servidor la aceptó de nuevo), solo si
   * no hay credencial activa y la rechazada sigue teniendo `expectedSecret`.
   * Devuelve `true` si la restauró.
   */
  restoreRejected(expectedSecret: string): Promise<boolean>;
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
/**
 * Error de `DeviceCredentialStore.load` cuando la credencial existe pero no se
 * pudo leer en este momento (archivo bloqueado por el antivirus o la copia de
 * seguridad, permisos pasajeros). No dice nada del contenido: se reintenta
 * sola. Un archivo que se lee pero no se descifra o está dañado lanza otro
 * error: ese no se arregla esperando.
 */
export class CredentialBusyError extends Error {
  override readonly name = 'CredentialBusyError';
}

/**
 * Credencial activa leída sin lanzar: `unreadable` si el archivo existe pero
 * no se puede leer. Con `transient` el fallo fue al leer el archivo
 * (`CredentialBusyError`) y puede pasar solo; sin él, no se pudo descifrar o
 * está dañado (otra llave del sistema, disco): la caja perdió su credencial y
 * debe emparejarse de nuevo con su base (con `--replace`). Ninguno es falta de
 * red, y la venta sigue (regla 1).
 */
export type CredentialRead =
  | { readonly status: 'ok'; readonly credential: DeviceCredential }
  | { readonly status: 'missing' }
  | { readonly status: 'unreadable'; readonly transient: boolean };

export async function readCredential(
  store: DeviceCredentialStore,
): Promise<CredentialRead> {
  let credential: DeviceCredential | null;
  try {
    credential = await store.load();
  } catch (error) {
    // Sin el detalle: el mensaje del sistema podría traer el contenido.
    return { status: 'unreadable', transient: isCredentialBusy(error) };
  }
  return credential ? { status: 'ok', credential } : { status: 'missing' };
}

/** Por nombre, no por `instanceof`: puede venir de otra copia del módulo. */
function isCredentialBusy(error: unknown): boolean {
  return error instanceof Error && error.name === 'CredentialBusyError';
}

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
  const [row] = await db.transaction(
    (tx) =>
      tx.query<{ terminal_id: string }>(
        'SELECT terminal_id FROM terminal_config WHERE id = 1',
        [],
      ),
    BACKGROUND_TRANSACTION,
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
  return db.transaction((tx) => lastLocalSeqIn(tx), BACKGROUND_TRANSACTION);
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
 * - Credencial ilegible: `SyncTransportError('auth', …, 'CREDENTIAL_UNREADABLE')`.
 * - Secreto rechazado (`DEVICE_AUTH_FAILED`: caja revocada, reemplazada o
 *   tenant cancelado): aparta la credencial como rechazada y la caja debe
 *   emparejarse de nuevo. Los eventos quedan en el outbox; nada se pierde.
 *   `recoverRejected` la prueba de nuevo por si el rechazo fue un error del
 *   servidor.
 * - Sin red: `SyncTransportError('network')`, igual que el envío.
 */
export class DeviceSession implements AccessTokenProvider {
  private cached: { token: string; expiresAtMs: number } | null = null;
  /**
   * Sube con cada `invalidate()`. Un token pedido antes de un cambio de
   * credencial (p. ej. un emparejamiento) no se guarda.
   */
  private generation = 0;
  /**
   * Secreto que el servidor negó y que no se pudo apartar (p. ej. el antivirus
   * tiene el archivo). Mientras siga siendo la credencial activa no se vuelve
   * a pedir token con él: solo `recoverRejected`, con su calendario. Sin esto
   * la caja preguntaría en cada ciclo (15 s) y gastaría el límite de
   * `deviceToken` que comparte con las demás cajas de la tienda.
   */
  private denied: string | null = null;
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

  /** Olvida el token (y el secreto negado): la credencial cambió. */
  invalidate(): void {
    this.cached = null;
    this.denied = null;
    this.generation++;
  }

  /**
   * `true` si el servidor negó esta credencial y no se pudo apartar: para el
   * ciclo cuenta como rechazada aunque siga en el espacio activo.
   */
  isDenied(credential: DeviceCredential): boolean {
    return this.denied !== null && credential.deviceSecret === this.denied;
  }

  /** Vuelve a intentar apartar la credencial negada. No va a la red. */
  async setAsideDenied(): Promise<void> {
    if (this.denied !== null) await this.setAside(this.denied);
  }

  /**
   * Prueba la credencial rechazada. Si el servidor la acepta de nuevo (el
   * rechazo vino de un backend mal configurado, ya corregido), la vuelve a
   * activar y deja su token listo. Devuelve `true` si la recuperó.
   *
   * - Sin rechazada, sin base enrolada (`terminalId` null) o si es de otra
   *   terminal que la base local, no va a la red. Una caja que perdió su base
   *   se enrola como terminal nueva (docs/arquitectura.md §2): con la
   *   credencial vieja reiniciaría `local_seq` y los consecutivos.
   * - Si la negada no se pudo apartar (`isDenied`), prueba esa, que sigue en
   *   el espacio activo.
   * - Si el servidor la sigue negando, la conserva para otro intento.
   * - Si entretanto la caja se emparejó de nuevo, gana la credencial nueva.
   * - Sin red u otro error: lanza, como `accessToken`.
   */
  async recoverRejected(terminalId: string | null): Promise<boolean> {
    if (terminalId === null) return false;
    const read = await readCredential(this.options.store);
    if (read.status === 'unreadable') return false;
    const active = read.status === 'ok' ? read.credential : null;
    if (active && !this.isDenied(active)) return false;
    const candidate = active ?? (await this.options.store.loadRejected());
    if (!candidate || candidate.deviceId !== terminalId) return false;
    const generation = this.generation;
    let response: DeviceTokenResponse;
    try {
      response = await this.exchange(candidate);
    } catch (error) {
      if (
        error instanceof SyncTransportError &&
        error.code === 'DEVICE_AUTH_FAILED'
      ) {
        return false;
      }
      throw error;
    }
    if (active) {
      // Sigue activa: basta con dejar de tratarla como negada, si entretanto
      // no cambió.
      const now = await readCredential(this.options.store);
      if (
        now.status !== 'ok' ||
        now.credential.deviceSecret !== candidate.deviceSecret
      ) {
        return false;
      }
      this.denied = null;
    } else if (
      // Si entretanto la caja se emparejó, no hay nada que restaurar.
      !(await this.options.store.restoreRejected(candidate.deviceSecret))
    ) {
      return false;
    }
    this.remember(response, generation);
    return true;
  }

  private async requestToken(): Promise<string> {
    const read = await readCredential(this.options.store);
    if (read.status === 'unreadable') {
      throw new SyncTransportError(
        'auth',
        'La credencial de la caja no se puede leer',
        read.transient ? 'CREDENTIAL_BUSY' : 'CREDENTIAL_UNREADABLE',
      );
    }
    if (read.status === 'missing') {
      throw new SyncTransportError(
        'auth',
        'La caja no está emparejada',
        'NOT_PAIRED',
      );
    }
    const credential = read.credential;
    if (this.isDenied(credential)) {
      // Ya negada y sin apartar: no se pregunta de nuevo (ver `denied`).
      await this.setAside(credential.deviceSecret);
      throw new SyncTransportError(
        'auth',
        'El servidor rechazó la credencial de la caja',
        'DEVICE_AUTH_FAILED',
      );
    }
    const generation = this.generation;
    let response: DeviceTokenResponse;
    try {
      response = await this.exchange(credential);
    } catch (error) {
      if (
        error instanceof SyncTransportError &&
        error.code === 'DEVICE_AUTH_FAILED'
      ) {
        this.cached = null;
        this.denied = credential.deviceSecret;
        await this.setAside(credential.deviceSecret);
      }
      throw error;
    }
    return this.remember(response, generation);
  }

  /**
   * Aparta la credencial negada, solo si sigue siendo la activa: si entretanto
   * la caja se emparejó de nuevo, la nueva se conserva. No se borra: queda
   * como respaldo (`recoverRejected`). Si apartarla falla (p. ej. el antivirus
   * tiene el archivo), queda en `denied` y se reintenta en el próximo ciclo,
   * sin volver a la red.
   */
  private async setAside(secret: string): Promise<void> {
    try {
      await this.options.store.reject(secret);
    } catch {
      return;
    }
    // `reject` no lanza si no pudo leer la activa (p. ej. bloqueada también
    // para leer): solo se olvida el secreto si de verdad ya no es la activa.
    const after = await readCredential(this.options.store);
    if (after.status === 'unreadable') return;
    if (after.status === 'ok' && after.credential.deviceSecret === secret) {
      return;
    }
    if (this.denied === secret) this.denied = null;
  }

  /** Cambia el secreto por un token (`deviceToken`). */
  private exchange(credential: DeviceCredential): Promise<DeviceTokenResponse> {
    return graphqlRequest<DeviceTokenResponse>(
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
  }

  /**
   * Guarda el token, salvo que la credencial haya cambiado mientras se pedía
   * (`generation` distinta): ese token se usa una vez y no queda en caché.
   */
  private remember(response: DeviceTokenResponse, generation: number): string {
    if (generation !== this.generation) return response.accessToken;
    const expiresAtMs = Date.parse(response.expiresAt);
    this.cached = {
      token: response.accessToken,
      // Si la fecha no se puede leer, se usa una sola vez.
      expiresAtMs: Number.isNaN(expiresAtMs) ? 0 : expiresAtMs,
    };
    return response.accessToken;
  }
}
