/**
 * Texto a bytes para impresoras térmicas. Las impresoras no hablan UTF-8:
 * usan una página de códigos de un byte que se elige con `ESC t n`. El número
 * de tabla cambia según el fabricante, por eso va en el perfil de la impresora
 * (`PrinterProfile.codePage.escTable`), no aquí.
 */

/** Páginas de códigos con tildes, ñ, ¿ y ¡ del español. */
export type CodePageName = 'cp858' | 'cp1252';

export interface CodePage {
  readonly name: CodePageName;
  /** Número de tabla para `ESC t n` en la impresora (depende del fabricante). */
  readonly escTable: number;
}

/**
 * CP858 = CP850 (Europa occidental, DOS) con € en 0xD5. Solo los caracteres
 * fuera de ASCII que usa un tiquete en Colombia.
 */
const CP858: Readonly<Record<string, number>> = {
  Ç: 0x80,
  ü: 0x81,
  é: 0x82,
  â: 0x83,
  ä: 0x84,
  à: 0x85,
  ç: 0x87,
  ê: 0x88,
  ë: 0x89,
  è: 0x8a,
  ï: 0x8b,
  î: 0x8c,
  ì: 0x8d,
  Ä: 0x8e,
  É: 0x90,
  ô: 0x93,
  ö: 0x94,
  ò: 0x95,
  û: 0x96,
  ù: 0x97,
  Ö: 0x99,
  Ü: 0x9a,
  á: 0xa0,
  í: 0xa1,
  ó: 0xa2,
  ú: 0xa3,
  ñ: 0xa4,
  Ñ: 0xa5,
  ª: 0xa6,
  º: 0xa7,
  '¿': 0xa8,
  '¡': 0xad,
  Á: 0xb5,
  Â: 0xb6,
  À: 0xb7,
  Ê: 0xd2,
  Ë: 0xd3,
  È: 0xd4,
  '€': 0xd5,
  Í: 0xd6,
  Î: 0xd7,
  Ï: 0xd8,
  Ó: 0xe0,
  Ô: 0xe2,
  Ò: 0xe3,
  Ú: 0xe9,
  Û: 0xea,
  Ù: 0xeb,
  '°': 0xf8,
  '·': 0xfa,
};

/** Windows-1252: Latin-1 en 0xA0–0xFF (igual al punto de código) y € en 0x80. */
function cp1252Byte(char: string): number | undefined {
  if (char === '€') return 0x80;
  const code = char.codePointAt(0) ?? 0;
  return code >= 0xa0 && code <= 0xff ? code : undefined;
}

const COMBINING_MARKS = /[̀-ͯ]/g;
/** Caracteres de control C0 y C1, y DEL: nunca deben llegar como texto. */
const isControl = (code: number) =>
  code < 0x20 || (code >= 0x7f && code <= 0x9f);

/**
 * Convierte texto a bytes de la página de códigos. Reglas:
 * - Los caracteres de control se eliminan: un nombre de producto con `ESC`
 *   inyectaría comandos en la impresora.
 * - Lo que la página no tiene se translitera quitando la tilde (ã → a) y, si
 *   aún no cabe, se imprime `?`.
 * Los saltos de línea no pasan por aquí: los pone el constructor de comandos.
 */
export function encodeText(text: string, codePage: CodePageName): number[] {
  const clean = [...text.normalize('NFC')]
    .filter((char) => !isControl(char.codePointAt(0) ?? 0))
    .join('');
  const bytes: number[] = [];
  for (const char of clean) {
    const code = char.codePointAt(0) ?? 0x3f;
    if (code >= 0x20 && code < 0x7f) {
      bytes.push(code);
      continue;
    }
    const mapped = mapChar(char, codePage);
    if (mapped !== undefined) {
      bytes.push(mapped);
      continue;
    }
    const base = char.normalize('NFD').replace(COMBINING_MARKS, '');
    const baseCode = base.length === 1 ? (base.codePointAt(0) ?? 0) : 0;
    bytes.push(baseCode >= 0x20 && baseCode < 0x7f ? baseCode : 0x3f);
  }
  return bytes;
}

function mapChar(char: string, codePage: CodePageName): number | undefined {
  return codePage === 'cp858' ? CP858[char] : cp1252Byte(char);
}

/** Inverso de `encodeText` (para el decodificador de pruebas y la impresora virtual). */
export function decodeByte(byte: number, codePage: CodePageName): string {
  if (byte < 0x80) return String.fromCharCode(byte);
  if (codePage === 'cp1252') {
    return byte === 0x80 ? '€' : byte >= 0xa0 ? String.fromCharCode(byte) : '?';
  }
  return CP858_REVERSE.get(byte) ?? '?';
}

const CP858_REVERSE = new Map(
  Object.entries(CP858).map(([char, byte]) => [byte, char] as const),
);
