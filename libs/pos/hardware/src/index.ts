// Hardware de la caja (regla 11): bytes ESC/POS y puertos que implementa
// cada envoltorio nativo. Angular nunca habla con dispositivos directamente.
export * from './lib/text-encoding';
export * from './lib/printer-profile';
export * from './lib/escpos';
export * from './lib/escpos-guard';
export * from './lib/raster-qr';
export * from './lib/layout';
export * from './lib/receipt';
export * from './lib/hardware-port';
export * from './lib/hardware-bridge';
export * from './lib/print-queue';
export * from './lib/print-queue-bridge';
export * from './lib/printer-store';
export * from './lib/printer-admin';
export * from './lib/cash-drawer';
