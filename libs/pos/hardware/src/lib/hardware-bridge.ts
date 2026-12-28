/**
 * Contrato del puente entre la interfaz (Angular, en el renderer o el WebView)
 * y el envoltorio nativo. Los errores cruzan el IPC como objetos planos: una
 * clase de error pierde su tipo al serializarse.
 */
import {
  type HardwarePort,
  PrinterError,
  type PrinterErrorKind,
  type PrinterInfo,
} from './hardware-port';

export type BridgeResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly kind: PrinterErrorKind;
      readonly message: string;
    };

/** Lo que el preload de Electron expone en `window` con `contextBridge`. */
export interface HardwareBridge {
  listPrinters(): Promise<BridgeResult<readonly PrinterInfo[]>>;
  print(printerId: string, bytes: Uint8Array): Promise<BridgeResult<null>>;
}

/** Nombre de la propiedad de `window` donde el preload deja el puente. */
export const HARDWARE_BRIDGE_KEY = 'mtPosHardware';

/** Canales IPC de Electron. */
export const HARDWARE_IPC = {
  listPrinters: 'hardware:list-printers',
  print: 'hardware:print',
} as const;

/** Tope de un trabajo de impresión: un tiquete largo con QR ocupa unos KB. */
export const MAX_PRINT_BYTES = 1024 * 1024;

/** El valor del puente, o su error como `PrinterError`. */
export function unwrapBridgeResult<T>(result: BridgeResult<T>): T {
  if (result.ok) return result.value;
  throw new PrinterError(result.kind, result.message);
}

/** `HardwarePort` para la interfaz, sobre el puente del envoltorio. */
export function createBridgeHardwarePort(bridge: HardwareBridge): HardwarePort {
  return {
    listPrinters: async () => unwrapBridgeResult(await bridge.listPrinters()),
    print: async (printerId, bytes) => {
      unwrapBridgeResult(await bridge.print(printerId, bytes));
    },
  };
}

/**
 * Mensajes que cruzan a la interfaz por tipo de error. El detalle (host,
 * puerto, código del sistema) se registra en el envoltorio, no se envía: la
 * interfaz no conoce direcciones. El texto visible al cajero sale del i18n de
 * la app a partir de `kind`; este mensaje es para el registro de la interfaz.
 */
const PUBLIC_MESSAGES: Readonly<Record<PrinterErrorKind, string>> = {
  offline: 'La impresora no está disponible',
  timeout: 'La impresora no respondió a tiempo',
  uncertain:
    'La conexión con la impresora se cortó; el tiquete pudo haber salido',
  unsupported: 'Este equipo no soporta esa conexión de impresora',
  invalid: 'Petición de impresión inválida',
  storage: 'No se pudo usar la cola de impresión',
};

/**
 * Convierte un error del envoltorio en el resultado que cruza el IPC. Los
 * errores `invalid` y `unsupported` conservan su mensaje (validaciones sin
 * direcciones); los demás llevan el mensaje genérico de su tipo.
 */
export function toBridgeError(error: unknown): BridgeResult<never> {
  if (error instanceof PrinterError) {
    const keep = error.kind === 'invalid' || error.kind === 'unsupported';
    return {
      ok: false,
      kind: error.kind,
      message: keep ? error.message : PUBLIC_MESSAGES[error.kind],
    };
  }
  return { ok: false, kind: 'offline', message: PUBLIC_MESSAGES.offline };
}
