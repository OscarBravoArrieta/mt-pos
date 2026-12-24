/**
 * Contrato del puente de sync entre la interfaz (Angular) y el envoltorio
 * nativo, que es quien tiene la base local, la credencial y la red
 * (docs/arquitectura.md §5). La interfaz solo ve el estado y manda el código
 * de emparejamiento: nunca el secreto, el token ni la URL del servidor.
 *
 * Todo cruza el IPC como objetos planos.
 */

/**
 * Lo que impide sincronizar o vender, de más a menos grave:
 * - `stale-local-data`: la base es una copia vieja (restaurada o clonada): el
 *   servidor ya recibió de esta terminal un `local_seq` mayor. La caja no
 *   vende (repetiría consecutivos DIAN); el sync sigue enviando. Soporte la
 *   enrola como terminal nueva.
 * - `local-db`: la base local no abrió (ver docs/pruebas-de-concepto/offline.md §6).
 * - `not-configured`: la caja no sabe a qué servidor hablar.
 * - `not-paired`: nunca se emparejó.
 * - `pairing-required`: el servidor rechazó su credencial (revocada o
 *   reemplazada); hay que emparejarla de nuevo.
 * - `credential-unreadable`: la credencial existe pero este equipo no la
 *   puede leer (otra llave del sistema, archivo dañado). El servidor no la
 *   rechazó: el problema es local. Se empareja de nuevo con `--replace`.
 * - `credential-busy`: el archivo de la credencial existe pero no se pudo
 *   leer ahora (antivirus, copia de seguridad). Se reintenta solo.
 * - `credential-blocked`: como `credential-busy`, pero lleva minutos así:
 *   hay que revisar el antivirus o los permisos del archivo. Emparejar no lo
 *   arregla, así que no se ofrece.
 * - `suspended`: el comercio está suspendido; el sync espera a que se
 *   reactive. La credencial se conserva.
 * - `auth`: el servidor rechazó el token por otra razón; se reintenta.
 * - `offline`: sin red.
 * - `server`: el servidor respondió con error.
 *
 * Salvo `stale-local-data`, ninguno impide vender (regla 1): los eventos
 * esperan en el outbox.
 */
export type SyncProblem =
  | 'stale-local-data'
  | 'local-db'
  | 'not-configured'
  | 'not-paired'
  | 'pairing-required'
  | 'credential-unreadable'
  | 'credential-busy'
  | 'credential-blocked'
  | 'suspended'
  | 'auth'
  | 'offline'
  | 'server';

export interface SyncStatus {
  readonly paired: boolean;
  /**
   * La caja ya recibió su terminal por syncPull (`terminal_config`). Una caja
   * enrolada sin credencial la perdió: se empareja de nuevo con su base.
   */
  readonly enrolled: boolean;
  /**
   * Enrolada y con su primera descarga completa (`initial_pull_at`): puede
   * vender. Mientras tanto la interfaz muestra «Descargando sus datos…».
   */
  readonly ready: boolean;
  /** Terminal de la credencial, o `null` sin emparejar. */
  readonly terminalId: string | null;
  /** Eventos por enviar o sin confirmar (PENDING y SENT). */
  readonly pending: number;
  /** Eventos apartados para revisión (conflicto o fila dañada). */
  readonly needsReview: number;
  /** ISO 8601 del último lote confirmado por el servidor. */
  readonly lastSyncAt: string | null;
  readonly online: boolean;
  readonly problem: SyncProblem | null;
}

export type PairingFailure =
  /** El código no tiene la forma XXXX-XXXX. */
  | 'INVALID_FORMAT'
  /** Vencido, usado, de otra terminal o mal escrito. */
  | 'INVALID_CODE'
  /**
   * La base local va atrás de lo que el servidor ya recibió de esta terminal
   * (copia vieja, disco clonado): no puede volver como esa terminal. Soporte
   * la enrola como terminal nueva.
   */
  | 'STALE_LOCAL_DATA'
  | 'OFFLINE'
  | 'SERVER'
  /** La caja no puede emparejarse ahora (sin base local o sin servidor). */
  | 'UNAVAILABLE';

export type PairingResult =
  | { readonly ok: true; readonly terminalId: string }
  | { readonly ok: false; readonly failure: PairingFailure };

/** Lo que el preload de Electron expone en `window` con `contextBridge`. */
export interface SyncBridge {
  status(): Promise<SyncStatus>;
  pair(code: string): Promise<PairingResult>;
}

/** Nombre de la propiedad de `window` donde el preload deja el puente. */
export const SYNC_BRIDGE_KEY = 'mtPosSync';

/** Canales IPC de Electron. */
export const SYNC_IPC = {
  status: 'sync:status',
  pair: 'sync:pair',
} as const;

/**
 * Código de `pair-device` sin guiones ni espacios, en mayúsculas, o `null` si
 * no tiene la forma: 8 caracteres de Crockford base32 (el servidor además
 * acepta I, L y O como 1, 1 y 0).
 */
export function normalizePairingInput(code: unknown): string | null {
  if (typeof code !== 'string' || code.length > 32) return null;
  const compact = code.replace(/[\s-]/g, '').toUpperCase();
  return /^[0-9A-Z]{8}$/.test(compact)
    ? `${compact.slice(0, 4)}-${compact.slice(4)}`
    : null;
}
