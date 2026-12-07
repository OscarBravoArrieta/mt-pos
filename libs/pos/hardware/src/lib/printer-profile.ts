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
   * `native`: QR con `GS ( k` (la mayoría de impresoras desde 2015).
   * `none`: la impresora no lo soporta; el QR en imagen ráster está pendiente.
   */
  readonly qr: 'native' | 'none';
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
};
