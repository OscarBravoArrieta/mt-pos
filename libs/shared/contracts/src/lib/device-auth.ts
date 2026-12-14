/**
 * Autenticación de la caja como dispositivo (docs/arquitectura.md §5,
 * «Autenticación de la caja»). Solo la usa el worker de sync: la venta nunca
 * pide token (regla 1).
 *
 * 1. Emparejamiento, una sola vez: la caja canjea un código de un solo uso
 *    (`pairDevice`) y recibe su `deviceId` y un secreto que guarda cifrado.
 * 2. Con red: cambia el secreto por un token de acceso de corta vida
 *    (`deviceToken`) y lo manda en `Authorization: Bearer` a `syncPush`.
 */

/** Plataformas de la caja. Coinciden con `DeviceRegistration.platform`. */
export const DEVICE_PLATFORMS = [
  'windows',
  'android',
  'linux',
  'macos',
] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];

/** Canje del código de emparejamiento (mutación `pairDevice`). */
export interface DevicePairingRequest {
  /** Código que muestra el comando `pair-device` (p. ej. `K7QM-3XPD`). */
  readonly code: string;
  readonly platform: DevicePlatform;
  readonly appVersion: string;
  /**
   * Terminal que la caja ya tiene en su base local, si la tiene. El servidor
   * rechaza el código, sin gastarlo, si fue emitido para otra terminal: así
   * una caja nunca queda con la credencial de otra (y un `--replace` mal
   * dirigido no le quita la suya a otra caja). Sin `terminalId` (caja sin
   * base local), un código de `--replace` se rechaza: esa caja se enrola
   * como terminal nueva.
   */
  readonly terminalId?: string;
  /**
   * Último `local_seq` que la caja asignó, solo junto con `terminalId`. Si va
   * atrás de lo que el servidor ya recibió de esa terminal, la base local es
   * una copia vieja: reusaría `local_seq` y consecutivos DIAN ya gastados
   * (regla 6). El servidor rechaza el código con `LOCAL_DATA_STALE`, sin
   * gastarlo. Una caja de una versión anterior no lo envía y pasa sin esa
   * verificación (regla 12).
   */
  readonly lastLocalSeq?: number;
}

export interface DevicePairingResponse {
  /** Id de la terminal: es el `terminalId` de los eventos de sync. */
  readonly deviceId: string;
  readonly tenantId: string;
  /**
   * Secreto del dispositivo. Se entrega una sola vez: el servidor solo guarda
   * su hash. La caja lo guarda cifrado (`DeviceCredentialStore`).
   */
  readonly deviceSecret: string;
}

/** Cambio del secreto por un token de acceso (mutación `deviceToken`). */
export interface DeviceTokenRequest {
  readonly deviceId: string;
  readonly deviceSecret: string;
  readonly appVersion: string;
}

export interface DeviceTokenResponse {
  /** JWT firmado (EdDSA). La caja no lo interpreta: solo lo reenvía. */
  readonly accessToken: string;
  /** ISO 8601: vencimiento del token, para renovarlo antes. */
  readonly expiresAt: string;
}

/**
 * Código del error de autenticación en `extensions.code` de GraphQL. Al
 * cliente nunca le llega el motivo exacto (dispositivo revocado, secreto
 * errado, tenant cancelado): solo que debe volver a autenticarse o, si el
 * secreto ya no sirve, volver a emparejarse.
 */
export type DeviceAuthErrorCode =
  | 'UNAUTHENTICATED' // falta el token o venció: pedir otro con el secreto
  | 'DEVICE_AUTH_FAILED' // el secreto no sirve: hay que emparejar de nuevo
  | 'PAIRING_CODE_INVALID' // código inexistente, vencido o ya usado
  | 'LOCAL_DATA_STALE' // la base local va atrás de lo que el servidor ya recibió
  | 'TENANT_SUSPENDED'; // comercio suspendido: el sync espera, la caja sigue vendiendo
