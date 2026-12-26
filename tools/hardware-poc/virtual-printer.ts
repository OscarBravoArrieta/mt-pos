// Impresora virtual de red (TCP 9100) para la prueba de hardware sin equipos.
// Recibe los bytes como una impresora real, los decodifica con el mismo
// decodificador de las pruebas y muestra el tiquete como texto.
//
// Programa: npx tsx --tsconfig tsconfig.base.json tools/hardware-poc/virtual-printer.ts [puerto] [ancho]
// Librería: startVirtualPrinter() en la prueba de humo de Electron.
import { createServer, type Server, type Socket } from 'node:net';
import { type DecodedTicket, decodeEscPos } from '@mt-pos/pos-hardware/testing';

/**
 * - `normal`: recibe todo y cierra cuando el cliente termina.
 * - `no-close`: recibe todo y nunca cierra su lado (impresoras que se quedan abiertas).
 * - `hang`: acepta la conexión y no lee nada (impresora colgada o sin papel).
 * - `reset`: corta la conexión apenas llega el primer byte.
 */
export type PrinterBehavior = 'normal' | 'no-close' | 'hang' | 'reset';

export interface ReceivedJob {
  readonly bytes: Uint8Array;
  readonly ticket: DecodedTicket;
  readonly receivedAt: number;
}

export interface VirtualPrinter {
  readonly port: number;
  readonly jobs: ReceivedJob[];
  behavior: PrinterBehavior;
  close(): Promise<void>;
}

export function startVirtualPrinter(
  options: {
    port?: number;
    width?: number;
    onJob?: (job: ReceivedJob) => void;
  } = {},
): Promise<VirtualPrinter> {
  const width = options.width ?? 48;
  const sockets = new Set<Socket>();
  const printer = {
    port: 0,
    jobs: [] as ReceivedJob[],
    behavior: 'normal' as PrinterBehavior,
    close: () => Promise.resolve(),
  };
  // allowHalfOpen: Node no cierra solo al recibir el FIN del cliente; así
  // `no-close` simula de verdad una impresora que deja la conexión abierta.
  const server: Server = createServer({ allowHalfOpen: true }, (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    const behavior = printer.behavior;
    if (behavior === 'hang') {
      socket.pause();
      return;
    }
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => {
      if (behavior === 'reset') {
        socket.resetAndDestroy();
        return;
      }
      chunks.push(chunk);
    });
    socket.on('end', () => {
      if (behavior === 'reset') return;
      const bytes = new Uint8Array(Buffer.concat(chunks));
      const job = {
        bytes,
        ticket: decodeEscPos(bytes, { width }),
        receivedAt: Date.now(),
      };
      printer.jobs.push(job);
      options.onJob?.(job);
      if (behavior === 'normal') socket.end();
    });
  });
  printer.close = () =>
    new Promise<void>((resolve) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => resolve());
    });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      const address = server.address();
      printer.port = typeof address === 'object' && address ? address.port : 0;
      resolve(printer);
    });
  });
}

/** El tiquete como se vería en papel, con marco del ancho de la impresora. */
export function preview(ticket: DecodedTicket, width: number): string {
  const border = `+${'-'.repeat(width)}+`;
  const body = ticket.lines.map((l) => `|${l.padEnd(width)}|`);
  const extras = [
    ...ticket.qrPrinted.map((q) => `QR: ${q}`),
    ...ticket.rasterImages.map(
      (i) => `Imagen: ${i.widthDots} × ${i.height} puntos`,
    ),
    `Cortes: ${ticket.cuts} · Pulsos de cajón: ${ticket.drawerPulses} · Bytes desconocidos: ${ticket.unknown.length}`,
  ];
  return [border, ...body, border, ...extras].join('\n');
}

// Uso como programa: deja la impresora escuchando y muestra cada tiquete.
if (process.argv[1]?.endsWith('virtual-printer.ts')) {
  const port = Number(process.argv[2] ?? 9100);
  const width = Number(process.argv[3] ?? 48);
  void startVirtualPrinter({
    port,
    width,
    onJob: (job) =>
      console.log(
        `\nTrabajo de ${job.bytes.length} bytes\n${preview(job.ticket, width)}`,
      ),
  }).then((p) =>
    console.log(
      `Impresora virtual en 127.0.0.1:${p.port} (${width} columnas). Ctrl+C para salir.`,
    ),
  );
}
