/**
 * Constructor de comandos ESC/POS (regla 11: los bytes se generan aquí; el
 * adaptador de cada plataforma solo los envía). Devuelve `Uint8Array`, que
 * existe igual en Node, Electron y el WebView de Android.
 *
 * Referencia: Epson ESC/POS Command Reference. Solo se usan comandos que
 * soportan las impresoras compatibles más comunes.
 */
import type { PrinterProfile } from './printer-profile';
import {
  type QrErrorCorrection,
  qrRasterImage,
  QrRasterError,
  type RasterImage,
} from './raster-qr';
import { encodeText } from './text-encoding';

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

export type Align = 'left' | 'center' | 'right';
/** Tope del QR modelo 2 en modo byte (versión 40), según la corrección. */
const QR_MAX_BYTES: Readonly<Record<QrErrorCorrection, number>> = {
  L: 2953,
  M: 2331,
  Q: 1663,
  H: 1273,
};

/**
 * Filas por bloque `GS v 0`. Las impresoras económicas tienen búferes
 * pequeños; partir la imagen en franjas evita que descarten una imagen alta.
 */
export const RASTER_BAND_ROWS = 128;

export class EscPosError extends Error {
  override readonly name = 'EscPosError';
}

export class EscPosBuilder {
  private readonly bytes: number[] = [];

  constructor(readonly profile: PrinterProfile) {}

  /** `ESC @` (reinicia formato) y `ESC t n` (página de códigos del perfil). */
  init(): this {
    return this.raw(ESC, 0x40, ESC, 0x74, this.profile.codePage.escTable);
  }

  align(align: Align): this {
    return this.raw(
      ESC,
      0x61,
      align === 'left' ? 0 : align === 'center' ? 1 : 2,
    );
  }

  bold(on: boolean): this {
    return this.raw(ESC, 0x45, on ? 1 : 0);
  }

  /** `GS ! n`: ancho y alto del carácter, 1 a 8 veces. */
  size(width: number, height: number): this {
    for (const value of [width, height]) {
      if (!Number.isInteger(value) || value < 1 || value > 8) {
        throw new EscPosError(`Tamaño de carácter inválido: ${value}`);
      }
    }
    return this.raw(GS, 0x21, ((width - 1) << 4) | (height - 1));
  }

  /** Texto sin salto de línea. Se limpia de caracteres de control. */
  text(text: string): this {
    this.bytes.push(...encodeText(text, this.profile.codePage.name));
    return this;
  }

  /** Texto y salto de línea. */
  line(text = ''): this {
    return this.text(text).raw(LF);
  }

  /** `ESC d n`: avanza n líneas. */
  feed(lines: number): this {
    return this.raw(ESC, 0x64, clampByte(lines));
  }

  /**
   * QR modelo 2. Con `qr: 'native'` usa `GS ( k` (modelo, tamaño del módulo,
   * corrección, guardar datos e imprimir); con `qr: 'raster'` lo dibuja como
   * imagen `GS v 0` centrada en el ancho imprimible. Solo ASCII imprimible:
   * el QR fiscal de la DIAN es ASCII.
   */
  qr(
    data: string,
    options: { moduleSize?: number; errorCorrection?: QrErrorCorrection } = {},
  ): this {
    if (this.profile.qr === 'none') {
      throw new EscPosError(`La impresora ${this.profile.id} no soporta QR`);
    }
    if (!data || !/^[\x20-\x7e]+$/.test(data)) {
      throw new EscPosError(
        'El QR solo admite ASCII imprimible y no puede ir vacío',
      );
    }
    // Mismo tope en los dos modos: con `GS ( k` la impresora no imprime
    // nada si el contenido excede la versión 40, y nadie se entera.
    const errorCorrection = options.errorCorrection ?? 'M';
    const maxBytes = QR_MAX_BYTES[errorCorrection];
    if (data.length > maxBytes) {
      throw new EscPosError(
        `El QR con corrección ${errorCorrection} admite hasta ${maxBytes} bytes`,
      );
    }
    const moduleSize = options.moduleSize ?? 6;
    if (!Number.isInteger(moduleSize) || moduleSize < 1 || moduleSize > 16) {
      throw new EscPosError(`Tamaño de módulo QR inválido: ${moduleSize}`);
    }
    if (this.profile.qr === 'raster') {
      try {
        return this.rasterImage(
          qrRasterImage(data, {
            widthDots: this.profile.printableDots,
            moduleSize,
            errorCorrection,
          }),
        );
      } catch (error) {
        if (error instanceof QrRasterError) {
          throw new EscPosError(error.message);
        }
        throw error;
      }
    }
    const ec = { L: 48, M: 49, Q: 50, H: 51 }[errorCorrection];
    const store = data.length + 3;
    return this.raw(GS, 0x28, 0x6b, 4, 0, 0x31, 0x41, 0x32, 0) // modelo 2
      .raw(GS, 0x28, 0x6b, 3, 0, 0x31, 0x43, moduleSize)
      .raw(GS, 0x28, 0x6b, 3, 0, 0x31, 0x45, ec)
      .raw(GS, 0x28, 0x6b, store & 0xff, store >> 8, 0x31, 0x50, 0x30)
      .raw(...encodeText(data, this.profile.codePage.name))
      .raw(GS, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30); // imprimir
  }

  /**
   * `GS v 0 m xL xH yL yH d…`: imagen de bits ráster en modo normal (m = 0),
   * en franjas de hasta `RASTER_BAND_ROWS` filas. Se llama al inicio de una
   * línea; la imagen no puede ser más ancha que el ancho imprimible.
   */
  rasterImage(image: RasterImage): this {
    const { widthDots, bytesPerRow, height, data } = image;
    if (
      widthDots < 1 ||
      widthDots > this.profile.printableDots ||
      bytesPerRow !== Math.ceil(widthDots / 8) ||
      height < 1 ||
      data.length !== bytesPerRow * height
    ) {
      throw new EscPosError('Imagen ráster inválida o más ancha que el papel');
    }
    for (let top = 0; top < height; top += RASTER_BAND_ROWS) {
      const rows = Math.min(RASTER_BAND_ROWS, height - top);
      this.raw(GS, 0x76, 0x30, 0, bytesPerRow & 0xff, bytesPerRow >> 8)
        .raw(rows & 0xff, rows >> 8)
        .rawBytes(data.subarray(top * bytesPerRow, (top + rows) * bytesPerRow));
    }
    return this;
  }

  /** `GS V m n`: avanza n líneas y corta (parcial o total, según el perfil). */
  cut(): this {
    if (this.profile.cut === 'none') return this.feed(4);
    return this.raw(GS, 0x56, this.profile.cut === 'full' ? 65 : 66, 3);
  }

  /** `ESC p m t1 t2`: pulso al cajón; los tiempos van en unidades de 2 ms. */
  drawerPulse(): this {
    const { pin, onMs, offMs } = this.profile.drawer;
    return this.raw(ESC, 0x70, pin, clampByte(onMs / 2), clampByte(offMs / 2));
  }

  build(): Uint8Array {
    return Uint8Array.from(this.bytes);
  }

  private raw(...bytes: number[]): this {
    this.bytes.push(...bytes);
    return this;
  }

  /** Sin spread: una imagen puede tener decenas de miles de bytes. */
  private rawBytes(bytes: Uint8Array): this {
    for (const b of bytes) this.bytes.push(b);
    return this;
  }
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

/** Bytes que solo abren el cajón (apertura sin venta, con permiso y registro). */
export function drawerPulseBytes(profile: PrinterProfile): Uint8Array {
  return new EscPosBuilder(profile).init().drawerPulse().build();
}
