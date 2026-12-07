/**
 * Quién puede usar el hardware por IPC. No basta con que el mensaje venga de
 * una ventana de la caja: si esa ventana navegara a otro sitio, ese sitio
 * conservaría el preload. Por eso se exige además el frame principal y una
 * URL permitida en el momento de cada llamada.
 */
import type { IpcMainInvokeEvent } from 'electron';

export interface SenderPolicy {
  /** Registra una ventana de la caja; se olvida sola al cerrarse. */
  trust(contents: {
    id: number;
    once(event: 'destroyed', listener: () => void): unknown;
  }): void;
  isTrusted(event: IpcMainInvokeEvent): boolean;
}

export function createSenderPolicy(
  isAllowedUrl: (url: string) => boolean,
): SenderPolicy {
  const trusted = new Set<number>();
  return {
    trust(contents) {
      const id = contents.id;
      trusted.add(id);
      contents.once('destroyed', () => trusted.delete(id));
    },
    isTrusted(event) {
      const frame = event.senderFrame;
      return (
        trusted.has(event.sender.id) &&
        frame !== null &&
        frame === event.sender.mainFrame &&
        isAllowedUrl(frame.url)
      );
    },
  };
}

/**
 * URL de desarrollo (`nx serve app-pos`): solo fuera del instalador y solo en
 * localhost. Una variable de entorno no puede convertir la caja instalada en
 * una ventana confiable de un sitio remoto.
 */
export function devServerUrl(
  isPackaged: boolean,
  value: string | undefined,
): URL | undefined {
  if (isPackaged || !value) return undefined;
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'http:' || !local) {
    throw new Error(
      `POS_DEV_SERVER_URL debe ser http://localhost: ${url.origin}`,
    );
  }
  return url;
}
