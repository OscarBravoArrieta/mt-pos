/**
 * QR fiscal como imagen ráster, para impresoras sin `GS ( k` (perfil con
 * `qr: 'raster'`). La librería `qrcode-generator` solo calcula la matriz de
 * módulos; la imagen y los bytes ESC/POS se arman aquí (regla 11).
 *
 * Diseño en docs/specs/hardware.md §3.
 */
import qrcode from 'qrcode-generator';

export type QrErrorCorrection = 'L' | 'M' | 'Q' | 'H';

/** Zona blanca alrededor del QR, en módulos (ISO/IEC 18004 pide 4). */
export const QR_QUIET_ZONE_MODULES = 4;

/**
 * Tamaño mínimo del módulo en puntos. A 203 dpi un punto mide 0,125 mm; con
 * un solo punto por módulo los lectores de celular fallan con frecuencia.
 */
export const QR_MIN_RASTER_MODULE_DOTS = 2;

/** Imagen de 1 bit por punto: fila por fila, el bit más alto a la izquierda; 1 = negro. */
export interface RasterImage {
  readonly widthDots: number;
  readonly height: number;
  /** Bytes por fila: `ceil(widthDots / 8)`. */
  readonly bytesPerRow: number;
  readonly data: Uint8Array;
}

export class QrRasterError extends Error {
  override readonly name = 'QrRasterError';
}

/** Matriz del QR modelo 2 (versión automática), sin zona blanca. `true` = módulo negro. */
export function qrModules(
  data: string,
  errorCorrection: QrErrorCorrection,
): boolean[][] {
  const code = qrcode(0, errorCorrection);
  code.addData(data, 'Byte');
  try {
    code.make();
  } catch {
    // La librería lanza un Error genérico ("code length overflow").
    throw new QrRasterError(
      `El contenido (${data.length} bytes) no cabe en un QR con corrección ${errorCorrection}`,
    );
  }
  const count = code.getModuleCount();
  return Array.from({ length: count }, (_, row) =>
    Array.from({ length: count }, (_, col) => code.isDark(row, col)),
  );
}

/**
 * Dibuja el QR centrado en una imagen de `widthDots` de ancho (el ancho
 * imprimible del perfil). Centrar dentro de la imagen evita depender de que
 * la impresora aplique `ESC a` a las imágenes, cosa que no todas hacen.
 *
 * El módulo pedido se reduce hasta que el QR, con su zona blanca, quepa en el
 * ancho; si no cabe ni con `QR_MIN_RASTER_MODULE_DOTS`, falla.
 */
export function qrRasterImage(
  data: string,
  options: {
    readonly widthDots: number;
    readonly moduleSize: number;
    readonly errorCorrection: QrErrorCorrection;
  },
): RasterImage & { readonly moduleDots: number } {
  const { widthDots } = options;
  if (!Number.isInteger(widthDots) || widthDots < 8 || widthDots > 65535) {
    throw new QrRasterError(`Ancho de imagen inválido: ${widthDots}`);
  }
  const modules = qrModules(data, options.errorCorrection);
  const side = modules.length + 2 * QR_QUIET_ZONE_MODULES;
  const moduleDots = Math.min(options.moduleSize, Math.floor(widthDots / side));
  if (moduleDots < QR_MIN_RASTER_MODULE_DOTS) {
    throw new QrRasterError(
      `El QR (${modules.length} módulos) no cabe en ${widthDots} puntos`,
    );
  }

  const sideDots = side * moduleDots;
  const offsetX = Math.floor((widthDots - sideDots) / 2);
  const quietDots = QR_QUIET_ZONE_MODULES * moduleDots;
  const bytesPerRow = Math.ceil(widthDots / 8);
  const image = new Uint8Array(bytesPerRow * sideDots);
  for (let y = 0; y < sideDots; y++) {
    const row = Math.floor((y - quietDots) / moduleDots);
    const dataRow = modules[row];
    if (y < quietDots || !dataRow) continue;
    for (let col = 0; col < dataRow.length; col++) {
      if (!dataRow[col]) continue;
      const x0 = offsetX + quietDots + col * moduleDots;
      for (let x = x0; x < x0 + moduleDots; x++) {
        image[y * bytesPerRow + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }
  return {
    widthDots,
    height: sideDots,
    bytesPerRow,
    data: image,
    moduleDots,
  };
}
