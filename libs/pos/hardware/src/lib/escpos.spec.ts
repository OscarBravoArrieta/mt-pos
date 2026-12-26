import { decodeEscPos } from '../testing';
import {
  drawerPulseBytes,
  EscPosBuilder,
  EscPosError,
  RASTER_BAND_ROWS,
} from './escpos';
import {
  GENERIC_58MM,
  GENERIC_58MM_RASTER_QR,
  GENERIC_80MM,
  GENERIC_80MM_RASTER_QR,
  type PrinterProfile,
} from './printer-profile';
import { qrRasterImage } from './raster-qr';
import { encodeText } from './text-encoding';

const hex = (bytes: Uint8Array | number[]) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');

describe('encodeText', () => {
  it('codifica tildes, ñ, ¿ ¡ y € en CP858', () => {
    expect(hex(encodeText('áéíóúÁÉÍÓÚñÑüÜ¿¡€°', 'cp858'))).toBe(
      'a0 82 a1 a2 a3 b5 90 d6 e0 e9 a4 a5 81 9a a8 ad d5 f8',
    );
  });

  it('codifica tildes, ñ y € en Windows-1252', () => {
    expect(hex(encodeText('áÑ€¿', 'cp1252'))).toBe('e1 d1 80 bf');
  });

  it('normaliza tildes compuestas (NFD) antes de codificar', () => {
    expect(encodeText('á', 'cp858')).toEqual([0xa0]);
  });

  it('translitera lo que no está en la página y pone ? a lo demás', () => {
    expect(String.fromCharCode(...encodeText('ãõ✓', 'cp858'))).toBe('ao?');
  });

  it('elimina caracteres de control: un nombre no puede inyectar comandos', () => {
    // ESC p 0 25 abriría el cajón; GS V 66 cortaría el papel. Quitar los
    // bytes de control (ESC, NUL, EM, GS, LF, DEL) los deja como texto inofensivo.
    const name = 'Arroz\x1bp\x00\x19\x1dVB\nX\x7f';
    expect(String.fromCharCode(...encodeText(name, 'cp858'))).toBe('ArrozpVBX');
  });
});

describe('EscPosBuilder', () => {
  it('init reinicia y elige la tabla de códigos del perfil', () => {
    expect(hex(new EscPosBuilder(GENERIC_80MM).init().build())).toBe(
      '1b 40 1b 74 13',
    );
    const cp1252: PrinterProfile = {
      ...GENERIC_80MM,
      codePage: { name: 'cp1252', escTable: 16 },
    };
    expect(hex(new EscPosBuilder(cp1252).init().build())).toBe(
      '1b 40 1b 74 10',
    );
  });

  it('formato: alineación, negrita, tamaño, avance y salto de línea', () => {
    const bytes = new EscPosBuilder(GENERIC_80MM)
      .align('center')
      .bold(true)
      .size(2, 2)
      .line('Ñ')
      .feed(3)
      .build();
    expect(hex(bytes)).toBe('1b 61 01 1b 45 01 1d 21 11 a5 0a 1b 64 03');
  });

  it('rechaza tamaños de carácter fuera de 1 a 8', () => {
    expect(() => new EscPosBuilder(GENERIC_80MM).size(0, 1)).toThrow(
      EscPosError,
    );
    expect(() => new EscPosBuilder(GENERIC_80MM).size(1, 9)).toThrow(
      EscPosError,
    );
  });

  it('QR nativo modelo 2 con GS ( k', () => {
    const bytes = new EscPosBuilder(GENERIC_80MM)
      .qr('ABC', { moduleSize: 6 })
      .build();
    expect(hex(bytes)).toBe(
      [
        '1d 28 6b 04 00 31 41 32 00', // modelo 2
        '1d 28 6b 03 00 31 43 06', // módulo 6
        '1d 28 6b 03 00 31 45 31', // corrección M
        '1d 28 6b 06 00 31 50 30 41 42 43', // guardar "ABC" (3 + 3)
        '1d 28 6b 03 00 31 51 30', // imprimir
      ].join(' '),
    );
  });

  it('QR: la longitud usa dos bytes (pL pH) para datos largos', () => {
    const data = 'x'.repeat(300);
    const decoded = decodeEscPos(
      new EscPosBuilder(GENERIC_80MM).qr(data).build(),
      {
        width: 48,
      },
    );
    expect(decoded.qrPrinted).toEqual([data]);
  });

  it('QR: rechaza vacío, no ASCII y demasiado largo', () => {
    const b = new EscPosBuilder(GENERIC_80MM);
    expect(() => b.qr('')).toThrow(EscPosError);
    expect(() => b.qr('café')).toThrow(EscPosError);
    expect(() => b.qr('x'.repeat(2954))).toThrow(EscPosError);
  });

  it('QR: el tope depende de la corrección, igual en nativo y en ráster', () => {
    for (const profile of [GENERIC_80MM, GENERIC_80MM_RASTER_QR]) {
      const b = new EscPosBuilder(profile);
      expect(() => b.qr('x'.repeat(2332))).toThrow(/hasta 2331/);
      expect(() => b.qr('x'.repeat(1274), { errorCorrection: 'H' })).toThrow(
        /hasta 1273/,
      );
    }
    expect(() =>
      new EscPosBuilder(GENERIC_80MM).qr('x'.repeat(2953), {
        errorCorrection: 'L',
      }),
    ).not.toThrow();
  });

  it('imagen ráster con GS v 0: ancho en bytes y alto, en dos bytes cada uno', () => {
    const image = {
      widthDots: 16,
      height: 2,
      bytesPerRow: 2,
      data: Uint8Array.from([0xff, 0x00, 0x81, 0x18]),
    };
    expect(
      hex(new EscPosBuilder(GENERIC_80MM).rasterImage(image).build()),
    ).toBe('1d 76 30 00 02 00 02 00 ff 00 81 18');
  });

  it(`imagen ráster: franjas de hasta ${RASTER_BAND_ROWS} filas`, () => {
    const height = RASTER_BAND_ROWS * 2 + 10;
    const image = {
      widthDots: 8,
      height,
      bytesPerRow: 1,
      data: new Uint8Array(height).fill(0xaa),
    };
    const decoded = decodeEscPos(
      new EscPosBuilder(GENERIC_80MM).rasterImage(image).build(),
      { width: 48 },
    );
    const bands = decoded.events.flatMap((e) =>
      e.type === 'raster' ? [e.rows] : [],
    );
    expect(bands).toEqual([RASTER_BAND_ROWS, RASTER_BAND_ROWS, 10]);
    expect(decoded.rasterImages).toHaveLength(1);
    expect(decoded.rasterImages[0]?.data).toEqual(image.data);
    expect(decoded.unknown).toEqual([]);
  });

  it('imagen ráster: rechaza una más ancha que el papel o mal formada', () => {
    const b = new EscPosBuilder(GENERIC_58MM);
    const wide = { widthDots: 392, height: 1, bytesPerRow: 49 };
    expect(() => b.rasterImage({ ...wide, data: new Uint8Array(49) })).toThrow(
      EscPosError,
    );
    expect(() =>
      b.rasterImage({
        widthDots: 8,
        height: 2,
        bytesPerRow: 1,
        data: new Uint8Array(1),
      }),
    ).toThrow(EscPosError);
  });

  for (const profile of [GENERIC_80MM_RASTER_QR, GENERIC_58MM_RASTER_QR]) {
    it(`${profile.id}: el QR sale como imagen del ancho del papel, sin GS ( k`, () => {
      const data =
        'https://catalogo-vpfe.dian.gov.co/document/searchqr?documentkey=5e1f0c0d3f2a';
      const decoded = decodeEscPos(
        new EscPosBuilder(profile).qr(data, { moduleSize: 4 }).build(),
        { width: profile.charsPerLine },
      );
      expect(decoded.qrPrinted).toEqual([]);
      expect(decoded.unknown).toEqual([]);
      const expected = qrRasterImage(data, {
        widthDots: profile.printableDots,
        moduleSize: 4,
        errorCorrection: 'M',
      });
      expect(decoded.rasterImages).toHaveLength(1);
      expect(decoded.rasterImages[0]?.widthDots).toBe(profile.printableDots);
      expect(decoded.rasterImages[0]?.height).toBe(expected.height);
      expect(decoded.rasterImages[0]?.data).toEqual(expected.data);
    });
  }

  it('QR ráster: mismas validaciones que el nativo, y falla si no cabe', () => {
    const b = new EscPosBuilder(GENERIC_58MM_RASTER_QR);
    expect(() => b.qr('')).toThrow(EscPosError);
    expect(() => b.qr('café')).toThrow(EscPosError);
    expect(() => b.qr('x'.repeat(2954))).toThrow(EscPosError);
    expect(() => b.qr('x'.repeat(2500))).toThrow(EscPosError);
    const narrow: PrinterProfile = {
      ...GENERIC_58MM_RASTER_QR,
      printableDots: 128,
    };
    expect(() => new EscPosBuilder(narrow).qr('x'.repeat(300))).toThrow(
      /no cabe/,
    );
  });

  it('QR: falla si la impresora no lo soporta', () => {
    const noQr: PrinterProfile = { ...GENERIC_58MM, qr: 'none' };
    expect(() => new EscPosBuilder(noQr).qr('ABC')).toThrow(/no soporta QR/);
  });

  it('corte parcial, total o solo avance según el perfil', () => {
    expect(hex(new EscPosBuilder(GENERIC_80MM).cut().build())).toBe(
      '1d 56 42 03',
    );
    const full: PrinterProfile = { ...GENERIC_80MM, cut: 'full' };
    expect(hex(new EscPosBuilder(full).cut().build())).toBe('1d 56 41 03');
    const none: PrinterProfile = { ...GENERIC_80MM, cut: 'none' };
    expect(hex(new EscPosBuilder(none).cut().build())).toBe('1b 64 04');
  });

  it('pulso del cajón en unidades de 2 ms', () => {
    expect(hex(drawerPulseBytes(GENERIC_80MM))).toBe(
      '1b 40 1b 74 13 1b 70 00 32 fa',
    );
  });
});
