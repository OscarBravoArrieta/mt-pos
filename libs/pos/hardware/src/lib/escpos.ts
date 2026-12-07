/**
 * Constructor de comandos ESC/POS (regla 11: los bytes se generan aquí; el
 * adaptador de cada plataforma solo los envía). Devuelve `Uint8Array`, que
 * existe igual en Node, Electron y el WebView de Android.
 *
 * Referencia: Epson ESC/POS Command Reference. Solo se usan comandos que
 * soportan las impresoras compatibles más comunes.
 */
import type { PrinterProfile } from './printer-profile';
import { encodeText } from './text-encoding';

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

export type Align = 'left' | 'center' | 'right';
export type QrErrorCorrection = 'L' | 'M' | 'Q' | 'H';

/** Tope práctico del QR modelo 2 en modo byte (versión 40, nivel L). */
const QR_MAX_BYTES = 2953;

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
   * QR modelo 2 con `GS ( k`: modelo, tamaño del módulo, corrección, guardar
   * datos e imprimir. Solo ASCII imprimible: el QR fiscal de la DIAN es ASCII.
   */
  qr(
    data: string,
    options: { moduleSize?: number; errorCorrection?: QrErrorCorrection } = {},
  ): this {
    if (this.profile.qr !== 'native') {
      throw new EscPosError(
        `La impresora ${this.profile.id} no soporta QR nativo; el QR ráster está pendiente`,
      );
    }
    if (!data || !/^[\x20-\x7e]+$/.test(data)) {
      throw new EscPosError(
        'El QR solo admite ASCII imprimible y no puede ir vacío',
      );
    }
    if (data.length > QR_MAX_BYTES) {
      throw new EscPosError(`El QR admite hasta ${QR_MAX_BYTES} bytes`);
    }
    const moduleSize = options.moduleSize ?? 6;
    if (!Number.isInteger(moduleSize) || moduleSize < 1 || moduleSize > 16) {
      throw new EscPosError(`Tamaño de módulo QR inválido: ${moduleSize}`);
    }
    const ec = { L: 48, M: 49, Q: 50, H: 51 }[options.errorCorrection ?? 'M'];
    const store = data.length + 3;
    return this.raw(GS, 0x28, 0x6b, 4, 0, 0x31, 0x41, 0x32, 0) // modelo 2
      .raw(GS, 0x28, 0x6b, 3, 0, 0x31, 0x43, moduleSize)
      .raw(GS, 0x28, 0x6b, 3, 0, 0x31, 0x45, ec)
      .raw(GS, 0x28, 0x6b, store & 0xff, store >> 8, 0x31, 0x50, 0x30)
      .raw(...encodeText(data, this.profile.codePage.name))
      .raw(GS, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30); // imprimir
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
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

/** Bytes que solo abren el cajón (apertura sin venta, con permiso y registro). */
export function drawerPulseBytes(profile: PrinterProfile): Uint8Array {
  return new EscPosBuilder(profile).init().drawerPulse().build();
}
