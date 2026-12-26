import { isRasterDotDark } from '../testing';
import {
  QR_MIN_RASTER_MODULE_DOTS,
  QR_QUIET_ZONE_MODULES,
  qrModules,
  qrRasterImage,
  QrRasterError,
} from './raster-qr';

// URL de consulta con un CUDE de 96 caracteres (ejemplo de cude.spec.ts en
// fiscal-co): el contenido típico del QR del tiquete POS.
const CUDE =
  '907e4444decc9e59c160a2fb3b6659b33dc5b632a5008922b9a62f83f757b1c448e47f5867f2b50dbdb96f48c7681168';
const DIAN_URL = `https://catalogo-vpfe.dian.gov.co/document/searchqr?documentkey=${CUDE}`;

describe('qrModules', () => {
  it('genera una matriz cuadrada con los patrones de posición', () => {
    const modules = qrModules(DIAN_URL, 'M');
    const n = modules.length;
    // Versión 1 = 21 módulos; cada versión suma 4.
    expect((n - 21) % 4).toBe(0);
    expect(modules.every((row) => row.length === n)).toBe(true);
    // Esquinas de los tres patrones de posición (7×7, borde negro).
    for (const [r, c] of [
      [0, 0],
      [0, n - 7],
      [n - 7, 0],
    ] as const) {
      expect(modules[r]?.[c]).toBe(true);
      expect(modules[r + 6]?.[c + 6]).toBe(true);
      expect(modules[r + 1]?.[c + 1]).toBe(false);
      expect(modules[r + 3]?.[c + 3]).toBe(true);
    }
  });

  it('a más corrección, más módulos para el mismo contenido', () => {
    expect(qrModules(DIAN_URL, 'H').length).toBeGreaterThan(
      qrModules(DIAN_URL, 'L').length,
    );
  });
});

describe('qrRasterImage', () => {
  it('cada módulo es un cuadrado de N×N puntos igual a la matriz, con zona blanca', () => {
    const modules = qrModules(DIAN_URL, 'M');
    const image = qrRasterImage(DIAN_URL, {
      widthDots: 576,
      moduleSize: 6,
      errorCorrection: 'M',
    });
    const side = modules.length + 2 * QR_QUIET_ZONE_MODULES;
    expect(image.moduleDots).toBe(6);
    expect(image.bytesPerRow).toBe(72);
    expect(image.height).toBe(side * 6);
    expect(image.data.length).toBe(72 * image.height);

    const offsetX = Math.floor((576 - side * 6) / 2);
    const quiet = QR_QUIET_ZONE_MODULES * 6;
    let mismatches = 0;
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.widthDots; x++) {
        const col = Math.floor((x - offsetX - quiet) / 6);
        const row = Math.floor((y - quiet) / 6);
        const expected =
          x >= offsetX + quiet && y >= quiet
            ? (modules[row]?.[col] ?? false)
            : false;
        if (isRasterDotDark(image, x, y) !== expected) mismatches++;
      }
    }
    expect(mismatches).toBe(0);
  });

  it('queda centrado en el ancho imprimible', () => {
    const image = qrRasterImage('ABC', {
      widthDots: 384,
      moduleSize: 4,
      errorCorrection: 'M',
    });
    // Versión 1: 21 + 8 = 29 módulos × 4 = 116 puntos; sobran 268, 134 por lado.
    const darkXs: number[] = [];
    for (let x = 0; x < 384; x++) {
      for (let y = 0; y < image.height; y++) {
        if (isRasterDotDark(image, x, y)) {
          darkXs.push(x);
          break;
        }
      }
    }
    expect(Math.min(...darkXs)).toBe(134 + 4 * 4);
    expect(Math.max(...darkXs)).toBe(384 - 134 - 4 * 4 - 1);
  });

  it('reduce el módulo para que un QR largo quepa en 58 mm', () => {
    // Contenido de ~450 caracteres, como el QR completo del documento POS.
    const long = `NumFac:POS-1000 FecFac:2026-12-26 HorFac:10:15:00-05:00 NitFac:900123456 DocAdq:222222222222 ValFac:100000.00 ValIva:19000.00 ValOtroIm:0.00 ValTolFac:119000.00 CUDE:${CUDE} QRCode:${DIAN_URL} ${'X'.repeat(60)}`;
    const image = qrRasterImage(long, {
      widthDots: 384,
      moduleSize: 6,
      errorCorrection: 'M',
    });
    expect(image.moduleDots).toBeLessThan(6);
    expect(image.moduleDots).toBeGreaterThanOrEqual(QR_MIN_RASTER_MODULE_DOTS);
    expect(image.height).toBeLessThanOrEqual(384);
  });

  it('falla si el QR no cabe ni con el módulo mínimo', () => {
    // 300 bytes con M: versión 11 o más (61 módulos + 8) × 2 > 128 puntos.
    expect(() =>
      qrRasterImage('x'.repeat(300), {
        widthDots: 128,
        moduleSize: 4,
        errorCorrection: 'M',
      }),
    ).toThrow(/no cabe en 128 puntos/);
  });

  it('falla con un error propio si el contenido excede la versión 40', () => {
    // Con H, la versión 40 admite 1.273 bytes.
    expect(() =>
      qrRasterImage('x'.repeat(1300), {
        widthDots: 576,
        moduleSize: 4,
        errorCorrection: 'H',
      }),
    ).toThrow(QrRasterError);
  });

  it('rechaza un ancho inválido', () => {
    expect(() =>
      qrRasterImage('ABC', {
        widthDots: 0,
        moduleSize: 4,
        errorCorrection: 'M',
      }),
    ).toThrow(QrRasterError);
  });
});
