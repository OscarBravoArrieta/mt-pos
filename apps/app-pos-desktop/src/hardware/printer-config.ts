/**
 * `printers.json`, el archivo de las primeras versiones. Se importa una sola
 * vez a la base local (desktop-printers.ts); después se ignora.
 */
import { existsSync, readFileSync } from 'node:fs';
import { parsePrinterDraft, type PrinterDraft } from '@mt-pos/pos-hardware';

/**
 * Formato: `[{ "id": "caja", "name": "Impresora caja", "profile": "generic-80mm",
 * "connection": { "kind": "network", "host": "192.168.1.50", "port": 9100 } }]`.
 * Lo que no se entiende se registra y se omite: la caja abre igual (regla 1).
 * El archivo no dice cuál tiene el cajón: queda sin marcar.
 */
export function readLegacyPrinters(file: string): PrinterDraft[] {
  try {
    if (!existsSync(file)) return [];
    const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    if (!Array.isArray(raw)) throw new Error('se esperaba una lista');
    return raw.flatMap((entry: Record<string, unknown> | null, i) => {
      try {
        return [
          parsePrinterDraft({
            ...entry,
            profileId: entry?.['profile'],
            receipt: i === 0,
            opensDrawer: false,
          }),
        ];
      } catch (error) {
        console.error(`[impresoras] printers.json[${i}] no se importó:`, error);
        return [];
      }
    });
  } catch (error) {
    console.error('[impresoras] printers.json no se pudo leer:', error);
    return [];
  }
}
