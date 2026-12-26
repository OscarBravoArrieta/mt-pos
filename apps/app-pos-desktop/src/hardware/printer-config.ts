/**
 * Impresoras configuradas en el equipo. En la prueba de concepto se leen de
 * `printers.json` en la carpeta de datos de la app; en el producto vivirán en
 * la base local y se configurarán desde la interfaz (pendiente).
 */
import { existsSync, readFileSync } from 'node:fs';
import {
  GENERIC_58MM,
  GENERIC_58MM_RASTER_QR,
  GENERIC_80MM,
  GENERIC_80MM_RASTER_QR,
  type PrinterConfig,
  type PrinterProfile,
} from '@mt-pos/pos-hardware';

const PROFILES: ReadonlyMap<string, PrinterProfile> = new Map([
  [GENERIC_80MM.id, GENERIC_80MM],
  [GENERIC_58MM.id, GENERIC_58MM],
  [GENERIC_80MM_RASTER_QR.id, GENERIC_80MM_RASTER_QR],
  [GENERIC_58MM_RASTER_QR.id, GENERIC_58MM_RASTER_QR],
]);

interface RawPrinter {
  id?: unknown;
  name?: unknown;
  profile?: unknown;
  connection?: {
    kind?: unknown;
    host?: unknown;
    port?: unknown;
    printerName?: unknown;
  };
}

/**
 * Formato: `[{ "id": "caja", "name": "Impresora caja", "profile": "generic-80mm",
 * "connection": { "kind": "network", "host": "192.168.1.50", "port": 9100 } }]`.
 * Una entrada inválida invalida el archivo entero: el proceso principal lo
 * registra y abre la caja sin impresoras (main.ts), nunca a medias.
 */
export function loadPrinterConfig(file: string): PrinterConfig[] {
  if (!existsSync(file)) return [];
  const raw = JSON.parse(readFileSync(file, 'utf8')) as RawPrinter[];
  if (!Array.isArray(raw)) throw new Error(`${file}: se esperaba una lista`);
  return raw.map((entry, i) => {
    const where = `${file}[${i}]`;
    if (
      !entry ||
      typeof entry.id !== 'string' ||
      typeof entry.name !== 'string'
    ) {
      throw new Error(`${where}: faltan id o name`);
    }
    const profile =
      typeof entry.profile === 'string'
        ? PROFILES.get(entry.profile)
        : undefined;
    if (!profile)
      throw new Error(`${where}: perfil desconocido ${String(entry.profile)}`);
    const c = entry.connection;
    if (c?.kind === 'network' && typeof c.host === 'string') {
      const port = c.port === undefined ? 9100 : Number(c.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`${where}: puerto inválido`);
      }
      return {
        id: entry.id,
        name: entry.name,
        profile,
        connection: { kind: 'network', host: c.host, port },
      };
    }
    if (c?.kind === 'windows-spooler' && typeof c.printerName === 'string') {
      return {
        id: entry.id,
        name: entry.name,
        profile,
        connection: { kind: 'windows-spooler', printerName: c.printerName },
      };
    }
    throw new Error(`${where}: conexión inválida`);
  });
}
