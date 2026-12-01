// Temporizadores del entorno. Existen en Node, Electron y el WebView de
// Android, pero el código agnóstico no carga tipos de DOM ni de Node, así que
// se toman de globalThis con un tipo mínimo.
type TimerId = unknown;

interface HostTimers {
  setTimeout(callback: () => void, ms: number): TimerId;
  clearTimeout(id: TimerId): void;
}

const host = globalThis as unknown as HostTimers;

export const setHostTimeout = (callback: () => void, ms: number): TimerId =>
  host.setTimeout(callback, ms);

export const clearHostTimeout = (id: TimerId): void => host.clearTimeout(id);
