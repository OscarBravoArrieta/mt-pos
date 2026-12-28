// Imprime el tiquete de ejemplo en una impresora de red real (o la virtual).
// Uso: npx tsx --tsconfig tsconfig.base.json tools/hardware-poc/print-sample.ts <host> [puerto] [perfil] [--cajon]
// Perfiles: generic-80mm (por defecto), generic-58mm y sus variantes con el QR
// en imagen (generic-80mm-raster-qr, generic-58mm-raster-qr).
import {
  GENERIC_58MM,
  GENERIC_58MM_RASTER_QR,
  GENERIC_80MM,
  GENERIC_80MM_RASTER_QR,
  drawerPulseBytes,
  renderReceipt,
} from '@mt-pos/pos-hardware';
import { createTcpTransport } from '../../apps/app-pos-desktop/src/hardware/tcp-transport';
import { SAMPLE_RECEIPT } from './sample-receipt';

const args = process.argv.slice(2);
const [host, portArg, profileArg] = args.filter((a) => !a.startsWith('--'));
if (!host) {
  console.error(
    'Uso: print-sample.ts <host> [puerto] [generic-80mm|generic-58mm|generic-80mm-raster-qr|generic-58mm-raster-qr] [--cajon]',
  );
  process.exit(2);
}
const profile =
  [GENERIC_58MM, GENERIC_80MM_RASTER_QR, GENERIC_58MM_RASTER_QR].find(
    (p) => p.id === profileArg,
  ) ?? GENERIC_80MM;
const bytes = Uint8Array.from([
  ...(args.includes('--cajon') ? drawerPulseBytes(profile) : []),
  ...renderReceipt(SAMPLE_RECEIPT, profile),
]);
const port = Number(portArg ?? 9100);

const start = Date.now();
createTcpTransport()
  .send({ kind: 'network', host, port }, bytes, { timeoutMs: 10_000 })
  .then(() =>
    console.log(
      `Enviados ${bytes.length} bytes a ${host}:${port} (${profile.id}) en ${Date.now() - start} ms`,
    ),
  )
  .catch((error: unknown) => {
    console.error(
      error instanceof Error ? `${error.name}: ${error.message}` : error,
    );
    process.exit(1);
  });
