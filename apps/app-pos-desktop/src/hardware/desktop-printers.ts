/**
 * Impresoras del escritorio: las carga de la base local, importa una vez el
 * `printers.json` de las primeras versiones y une la configuración con el PIN
 * de los usuarios de la caja (docs/specs/hardware.md §5).
 */
import {
  type HardwarePort,
  PrinterAdmin,
  type PrinterConfig,
  PrinterStore,
} from '@mt-pos/pos-hardware';
import { listPosUsers, recordDrawerOpening } from '@mt-pos/pos-feature-sale';
import type { LocalDatabase } from '@mt-pos/pos-sync';
import { authorizeWithPin } from './pin-authorization';
import { readLegacyPrinters } from './printer-config';

export async function openDesktopPrinters(options: {
  readonly db: LocalDatabase;
  readonly hardware: Pick<HardwarePort, 'print'> & {
    setPrinters(printers: readonly PrinterConfig[]): void;
  };
  readonly legacyFile: string;
}): Promise<PrinterAdmin> {
  const { db, hardware } = options;
  const store = new PrinterStore(db);
  const legacy = readLegacyPrinters(options.legacyFile);
  if (legacy.length) await store.importOnce(legacy);
  hardware.setPrinters(await store.list());
  return new PrinterAdmin({
    store,
    hardware,
    listUsers: () => listPosUsers(db),
    authorize: (supervisorId, pin) =>
      authorizeWithPin(db, {
        supervisorId,
        pin,
        action: 'update',
        subject: 'Printer',
      }),
    recordDrawerTest: (userId, printerId) =>
      recordDrawerOpening(
        db,
        { now: () => new Date() },
        { userId, printerId, reason: 'PRINTER_TEST' },
      ),
    onChange: (printers) => hardware.setPrinters(printers),
    onError: (error) => console.error('[impresoras]', error),
  });
}
