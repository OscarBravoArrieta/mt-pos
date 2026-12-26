/**
 * Decodificador ESC/POS para pruebas y para la impresora virtual
 * (tools/hardware-poc). Entiende los comandos que genera `EscPosBuilder` y
 * marca como desconocido cualquier otro byte de control, para que una prueba
 * detecte comandos inyectados o mal formados.
 */
import type { RasterImage } from '../lib/raster-qr';
import { type CodePageName, decodeByte } from '../lib/text-encoding';

export type EscPosEvent =
  | { readonly type: 'init' }
  | { readonly type: 'codepage'; readonly table: number }
  | { readonly type: 'align'; readonly align: 'left' | 'center' | 'right' }
  | { readonly type: 'bold'; readonly on: boolean }
  | { readonly type: 'size'; readonly width: number; readonly height: number }
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'newline' }
  | { readonly type: 'feed'; readonly lines: number }
  | { readonly type: 'qr-store'; readonly data: string }
  | { readonly type: 'qr-print' }
  | { readonly type: 'qr-setting'; readonly fn: number; readonly value: number }
  | {
      readonly type: 'raster';
      readonly bytesPerRow: number;
      readonly rows: number;
      readonly data: Uint8Array;
    }
  | { readonly type: 'cut'; readonly mode: 'full' | 'partial' }
  | {
      readonly type: 'drawer';
      readonly pin: number;
      readonly onMs: number;
      readonly offMs: number;
    }
  | {
      readonly type: 'unknown';
      readonly byte: number;
      readonly offset: number;
    };

export interface DecodedTicket {
  readonly events: readonly EscPosEvent[];
  /** Líneas impresas como texto, con la alineación aplicada al ancho. */
  readonly lines: readonly string[];
  readonly qrPrinted: readonly string[];
  /**
   * Imágenes `GS v 0`. Las franjas seguidas del mismo ancho se unen en una
   * sola imagen, como salen en el papel.
   */
  readonly rasterImages: readonly RasterImage[];
  readonly cuts: number;
  readonly drawerPulses: number;
  readonly unknown: readonly { byte: number; offset: number }[];
}

/**
 * `tables` traduce el número de `ESC t n` a la página de códigos. Por defecto,
 * la numeración de Epson (19 = PC858, 16 = WPC1252).
 */
export function decodeEscPos(
  bytes: Uint8Array,
  options: { width: number; tables?: Readonly<Record<number, CodePageName>> },
): DecodedTicket {
  const tables = options.tables ?? { 19: 'cp858', 16: 'cp1252' };
  const events: EscPosEvent[] = [];
  let codePage: CodePageName = 'cp858';
  let text = '';
  let pendingQr: string | undefined;
  const flushText = () => {
    if (text) events.push({ type: 'text', text });
    text = '';
  };

  let i = 0;
  const at = (k: number) => bytes[i + k] ?? 0;
  while (i < bytes.length) {
    const b = bytes[i];
    if (b === 0x0a) {
      flushText();
      events.push({ type: 'newline' });
      i += 1;
    } else if (b === 0x1b) {
      flushText();
      const cmd = at(1);
      if (cmd === 0x40) {
        events.push({ type: 'init' });
        i += 2;
      } else if (cmd === 0x74) {
        codePage = tables[at(2)] ?? codePage;
        events.push({ type: 'codepage', table: at(2) });
        i += 3;
      } else if (cmd === 0x61) {
        events.push({
          type: 'align',
          align: (['left', 'center', 'right'] as const)[at(2)] ?? 'left',
        });
        i += 3;
      } else if (cmd === 0x45) {
        events.push({ type: 'bold', on: at(2) === 1 });
        i += 3;
      } else if (cmd === 0x64) {
        events.push({ type: 'feed', lines: at(2) });
        i += 3;
      } else if (cmd === 0x70) {
        events.push({
          type: 'drawer',
          pin: at(2),
          onMs: at(3) * 2,
          offMs: at(4) * 2,
        });
        i += 5;
      } else {
        events.push({ type: 'unknown', byte: b, offset: i });
        i += 1;
      }
    } else if (b === 0x1d) {
      flushText();
      const cmd = at(1);
      if (cmd === 0x21) {
        events.push({
          type: 'size',
          width: (at(2) >> 4) + 1,
          height: (at(2) & 0x0f) + 1,
        });
        i += 3;
      } else if (cmd === 0x56) {
        events.push({
          type: 'cut',
          mode: at(2) === 65 || at(2) === 0 ? 'full' : 'partial',
        });
        i += at(2) >= 65 ? 4 : 3;
      } else if (cmd === 0x76 && at(2) === 0x30) {
        const bytesPerRow = at(4) + (at(5) << 8);
        const rows = at(6) + (at(7) << 8);
        const end = i + 8 + bytesPerRow * rows;
        if (bytesPerRow < 1 || rows < 1 || end > bytes.length) {
          events.push({ type: 'unknown', byte: b, offset: i });
          i += 1;
        } else {
          events.push({
            type: 'raster',
            bytesPerRow,
            rows,
            data: bytes.slice(i + 8, end),
          });
          i = end;
        }
      } else if (cmd === 0x28 && at(2) === 0x6b) {
        const length = at(3) + (at(4) << 8);
        const fn = at(6);
        const payload = bytes.slice(i + 5, i + 5 + length);
        if (fn === 0x50) {
          pendingQr = Array.from(payload.slice(3), (c) =>
            decodeByte(c, codePage),
          ).join('');
          events.push({ type: 'qr-store', data: pendingQr });
        } else if (fn === 0x51) {
          events.push({ type: 'qr-print' });
        } else {
          events.push({
            type: 'qr-setting',
            fn,
            value: payload[payload.length - 1] ?? 0,
          });
        }
        i += 5 + length;
      } else {
        events.push({ type: 'unknown', byte: b, offset: i });
        i += 1;
      }
    } else if (b < 0x20 || b === 0x7f) {
      flushText();
      events.push({ type: 'unknown', byte: b, offset: i });
      i += 1;
    } else {
      text += decodeByte(b, codePage);
      i += 1;
    }
  }
  flushText();
  return summarize(events, options.width);
}

function summarize(
  events: readonly EscPosEvent[],
  width: number,
): DecodedTicket {
  const lines: string[] = [];
  const qrPrinted: string[] = [];
  const rasterImages: RasterImage[] = [];
  let align: 'left' | 'center' | 'right' = 'left';
  let current = '';
  let lastQr: string | undefined;
  const pushLine = (value: string) => {
    const pad = Math.max(0, width - [...value].length);
    const left =
      align === 'center' ? Math.floor(pad / 2) : align === 'right' ? pad : 0;
    lines.push((' '.repeat(left) + value).trimEnd());
  };
  let previous: EscPosEvent | undefined;
  for (const e of events) {
    if (e.type === 'raster') {
      const last = rasterImages.at(-1);
      if (
        previous?.type === 'raster' &&
        last &&
        last.bytesPerRow === e.bytesPerRow
      ) {
        const data = new Uint8Array(last.data.length + e.data.length);
        data.set(last.data);
        data.set(e.data, last.data.length);
        rasterImages[rasterImages.length - 1] = {
          ...last,
          height: last.height + e.rows,
          data,
        };
      } else {
        rasterImages.push({
          widthDots: e.bytesPerRow * 8,
          height: e.rows,
          bytesPerRow: e.bytesPerRow,
          data: e.data,
        });
        pushLine('[imagen]');
      }
    }
    previous = e;
    if (e.type === 'align') align = e.align;
    else if (e.type === 'text') current += e.text;
    else if (e.type === 'newline') {
      pushLine(current);
      current = '';
    } else if (e.type === 'qr-store') lastQr = e.data;
    else if (e.type === 'qr-print' && lastQr !== undefined) {
      qrPrinted.push(lastQr);
      pushLine('[QR]');
    }
  }
  if (current) pushLine(current);
  return {
    events,
    lines,
    qrPrinted,
    rasterImages,
    cuts: events.filter((e) => e.type === 'cut').length,
    drawerPulses: events.filter((e) => e.type === 'drawer').length,
    unknown: events.flatMap((e) =>
      e.type === 'unknown' ? [{ byte: e.byte, offset: e.offset }] : [],
    ),
  };
}

/** `true` si el punto (x, y) de la imagen es negro. */
export function isRasterDotDark(
  image: RasterImage,
  x: number,
  y: number,
): boolean {
  const byte = image.data[y * image.bytesPerRow + (x >> 3)] ?? 0;
  return (byte & (0x80 >> (x & 7))) !== 0;
}
