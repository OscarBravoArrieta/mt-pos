/**
 * Puertos de hardware (regla 11). Angular solo conoce `HardwarePort`; cada
 * envoltorio (Electron, Capacitor) lo implementa con sus `PrinterTransport`.
 */
import type { PrinterProfile } from './printer-profile';

/** Cómo se llega a la impresora. Solo lo ve el envoltorio nativo. */
export type PrinterConnection =
  | { readonly kind: 'network'; readonly host: string; readonly port: number }
  | { readonly kind: 'windows-spooler'; readonly printerName: string }
  | { readonly kind: 'bluetooth'; readonly address: string };

/** Impresora configurada en la caja (se guarda en la base local). */
export interface PrinterConfig {
  readonly id: string;
  readonly name: string;
  readonly profile: PrinterProfile;
  readonly connection: PrinterConnection;
  /** Es la de tiquetes (máximo una por caja). */
  readonly receipt: boolean;
  /** Tiene el cajón conectado. */
  readonly opensDrawer: boolean;
}

/** Lo que ve la interfaz: sin direcciones ni puertos. */
export interface PrinterInfo {
  readonly id: string;
  readonly name: string;
  readonly profile: PrinterProfile;
  /** Es la de tiquetes (máximo una por caja). */
  readonly receipt: boolean;
  /** Tiene el cajón conectado. */
  readonly opensDrawer: boolean;
}

/**
 * Lo que usa Angular. `print` envía una sola vez, sin guardar ni reintentar:
 * es para las pruebas de impresora. El pulso del cajón no pasa por aquí desde
 * la interfaz (`assertPrintable`): va por `CashDrawerPort`, con su registro.
 * Los tiquetes van por la cola (`PrintQueuePort`).
 *
 * Imprimir nunca es parte de la venta (regla 1): se llama después de confirmar
 * la transacción SQLite de la venta, fuera de ella, sin que la venta espere el
 * resultado. Un error de impresión no cambia ningún estado de la venta; se
 * reimprime desde el historial. Ante `uncertain` no se reintenta solo.
 */
export interface HardwarePort {
  listPrinters(): Promise<readonly PrinterInfo[]>;
  print(printerId: string, bytes: Uint8Array): Promise<void>;
}

/** Lo que implementa cada envoltorio por tipo de conexión. */
export interface PrinterTransport {
  send(
    connection: PrinterConnection,
    bytes: Uint8Array,
    options: { readonly timeoutMs: number },
  ): Promise<void>;
}

/**
 * - `offline`: no se llegó a la impresora (apagada, desconectada, IP errada).
 * - `timeout`: no respondió a tiempo.
 * - `uncertain`: la conexión se cortó después de enviar; la impresora pudo
 *   haber impreso. No se reintenta solo: reintentar duplicaría el tiquete.
 * - `unsupported`: el envoltorio no tiene ese tipo de conexión.
 * - `invalid`: la petición no es válida (impresora desconocida, datos vacíos).
 * - `storage`: la base local no guardó el trabajo en la cola. No se imprimió.
 */
export type PrinterErrorKind =
  'offline' | 'timeout' | 'uncertain' | 'unsupported' | 'invalid' | 'storage';

export class PrinterError extends Error {
  override readonly name = 'PrinterError';
  constructor(
    readonly kind: PrinterErrorKind,
    message: string,
  ) {
    super(message);
  }
}
