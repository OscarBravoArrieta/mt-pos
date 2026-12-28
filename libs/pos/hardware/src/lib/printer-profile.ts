import type { CodePage } from './text-encoding';

/**
 * Lo que cambia de una impresora a otra y afecta los bytes. Los perfiles de
 * los equipos certificados (la lista corta de docs/arquitectura.md §3) se
 * agregan cuando se prueben con equipos reales.
 */
export interface PrinterProfile {
  readonly id: string;
  readonly paperWidthMm: 58 | 80;
  /** Caracteres por línea con la fuente A (58 mm: 32; 80 mm: 48 o 42). */
  readonly charsPerLine: number;
  readonly codePage: CodePage;
  /**
   * Ancho imprimible en puntos (a 203 dpi: 384 en 58 mm, 576 en 80 mm). Se
   * usa para el QR en imagen; se confirma al certificar cada equipo.
   */
  readonly printableDots: number;
  /**
   * `native`: QR con `GS ( k` (la mayoría de impresoras desde 2015).
   * `raster`: la impresora no tiene QR propio; se imprime como imagen `GS v 0`.
   * `none`: sin QR; el tiquete con QR no se puede imprimir en ella.
   */
  readonly qr: 'native' | 'raster' | 'none';
  readonly cut: 'partial' | 'full' | 'none';
  /** Pulso del cajón por el conector RJ11 de la impresora. */
  readonly drawer: {
    readonly pin: 0 | 1;
    readonly onMs: number;
    readonly offMs: number;
  };
}

const DEFAULT_DRAWER = { pin: 0, onMs: 100, offMs: 500 } as const;

/** Genérico de 80 mm, compatible con Epson (PC858 = tabla 19). */
export const GENERIC_80MM: PrinterProfile = {
  id: 'generic-80mm',
  paperWidthMm: 80,
  charsPerLine: 48,
  printableDots: 576,
  codePage: { name: 'cp858', escTable: 19 },
  qr: 'native',
  cut: 'partial',
  drawer: DEFAULT_DRAWER,
};

/** Genérico de 58 mm, compatible con Epson (PC858 = tabla 19). */
export const GENERIC_58MM: PrinterProfile = {
  ...GENERIC_80MM,
  id: 'generic-58mm',
  paperWidthMm: 58,
  charsPerLine: 32,
  printableDots: 384,
};

/** Genérico de 80 mm sin QR nativo: el QR va como imagen ráster. */
export const GENERIC_80MM_RASTER_QR: PrinterProfile = {
  ...GENERIC_80MM,
  id: 'generic-80mm-raster-qr',
  qr: 'raster',
};

/** Genérico de 58 mm sin QR nativo: el QR va como imagen ráster. */
export const GENERIC_58MM_RASTER_QR: PrinterProfile = {
  ...GENERIC_58MM,
  id: 'generic-58mm-raster-qr',
  qr: 'raster',
};

/** Perfiles que se pueden elegir. El id queda guardado en la base local. */
export const PRINTER_PROFILES: readonly PrinterProfile[] = [
  GENERIC_80MM,
  GENERIC_58MM,
  GENERIC_80MM_RASTER_QR,
  GENERIC_58MM_RASTER_QR,
];
