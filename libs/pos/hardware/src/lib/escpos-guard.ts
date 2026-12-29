/**
 * Lista cerrada de comandos ESC/POS que la interfaz puede mandar a imprimir
 * (docs/specs/hardware.md §6): los de `EscPosBuilder`, menos el pulso del
 * cajón, que solo sale por canales con registro. Cualquier otro byte de
 * control se rechaza, porque detrás de un comando desconocido no se sabe qué
 * leería la impresora.
 */
import { PrinterError } from './hardware-port';

const ESC = 0x1b;
const GS = 0x1d;
/** `ESC @`, sin argumentos. */
const ESC_INIT = 0x40;
/** `ESC t`, `a`, `E`, `d`: un argumento. */
const ESC_ONE_ARGUMENT: readonly number[] = [0x74, 0x61, 0x45, 0x64];

/**
 * Largo del comando que empieza en `i`, o `null` si no se admite o si le falta
 * parte de la cabecera: con ella incompleta el largo no se puede calcular.
 */
function commandLength(bytes: Uint8Array, i: number): number | null {
  const at = (k: number) => bytes[i + k] ?? -1;
  if (at(0) === ESC) {
    if (at(1) === ESC_INIT) return 2;
    return ESC_ONE_ARGUMENT.includes(at(1)) ? 3 : null;
  }
  if (at(0) !== GS) return null;
  // GS ! n: tamaño.
  if (at(1) === 0x21) return 3;
  // GS V 65|66 n: corte.
  if (at(1) === 0x56) return at(2) === 65 || at(2) === 66 ? 4 : null;
  // GS ( k: QR.
  if (at(1) === 0x28 && at(2) === 0x6b) {
    return i + 5 > bytes.length ? null : 5 + at(3) + (at(4) << 8);
  }
  // GS v 0: imagen.
  if (at(1) === 0x76 && at(2) === 0x30) {
    if (i + 8 > bytes.length) return null;
    return 8 + (at(4) + (at(5) << 8)) * (at(6) + (at(7) << 8));
  }
  return null;
}

/** Lanza `invalid` si el trabajo abre el cajón o trae un comando ajeno. */
export function assertPrintable(bytes: Uint8Array): void {
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i];
    if (b === 0x0a || (b >= 0x20 && b !== 0x7f)) {
      i += 1;
      continue;
    }
    const length = commandLength(bytes, i);
    // Un comando incompleto se comería los bytes del trabajo siguiente.
    if (length === null || i + length > bytes.length) {
      throw new PrinterError(
        'invalid',
        'El trabajo de impresión trae un comando no permitido',
      );
    }
    i += length;
  }
}
