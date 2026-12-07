/**
 * Impresora de red (TCP 9100, "raw"/JetDirect): abre la conexión, escribe los
 * bytes y cierra. La impresora imprime lo que recibe; no responde nada.
 *
 * Los mensajes de error llevan host y puerto para el registro del proceso
 * principal; a la interfaz solo llega el tipo de error (hardware-ipc.ts).
 */
import { Socket } from 'node:net';
import {
  type PrinterConnection,
  PrinterError,
  type PrinterTransport,
} from '@mt-pos/pos-hardware';

/** Espera a que la impresora cierre después de recibir todo. */
const CLOSE_GRACE_MS = 1500;

export function createTcpTransport(): PrinterTransport {
  return {
    send(connection: PrinterConnection, bytes, { timeoutMs }) {
      if (connection.kind !== 'network') {
        return Promise.reject(
          new PrinterError(
            'unsupported',
            `Conexión ${connection.kind} no es de red`,
          ),
        );
      }
      const { host, port } = connection;
      return new Promise<void>((resolve, reject) => {
        const socket = new Socket();
        let settled = false;
        // Antes de conectar, la impresora seguro no imprimió; después, pudo
        // haber impreso aunque la conexión falle (`uncertain`).
        let connected = false;
        const finish = (error?: PrinterError) => {
          if (settled) return;
          settled = true;
          socket.destroy();
          if (error) reject(error);
          else resolve();
        };
        // Cubre conexión y envío: una impresora colgada no bloquea la caja.
        socket.setTimeout(timeoutMs, () =>
          finish(
            new PrinterError(
              connected ? 'uncertain' : 'timeout',
              `Impresora ${host}:${port}: sin respuesta en ${timeoutMs} ms${connected ? ' después de conectar' : ''}`,
            ),
          ),
        );
        socket.once('error', (error: NodeJS.ErrnoException) =>
          finish(
            new PrinterError(
              connected ? 'uncertain' : 'offline',
              `Impresora ${host}:${port}: ${error.code ?? error.message}`,
            ),
          ),
        );
        // `close` llega cuando la impresora recibió todo y cerró su lado.
        socket.once('close', () => finish());
        socket.connect(port, host, () => {
          connected = true;
          const data = Buffer.from(
            bytes.buffer,
            bytes.byteOffset,
            bytes.byteLength,
          );
          socket.end(data, () => {
            // Algunas impresoras no cierran su lado: con los datos ya
            // entregados al sistema, se da por impreso tras un margen corto
            // en vez de esperar hasta el tiempo máximo y reportar un error.
            setTimeout(() => finish(), CLOSE_GRACE_MS).unref();
          });
        });
      });
    },
  };
}
