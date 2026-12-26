/**
 * `FetchLike` de pos-sync sobre `CapacitorHttp`: la petición la hace Android,
 * no el WebView. Así el servidor no necesita abrir CORS a `https://localhost`
 * (el origen del WebView), y el `fetch` normal sigue sirviendo para los
 * archivos de la app (las migraciones). No se activa el parche global de
 * Capacitor, que reemplaza `window.fetch` para todo.
 *
 * `CapacitorHttp` no se puede abortar: el tiempo máximo lo impone
 * `graphql-client` (la respuesta tardía se descarta) y aquí, además, los
 * tiempos de conexión y de lectura del lado nativo.
 */
import type { FetchLike } from '@mt-pos/pos-sync';

/** Lo que el adaptador usa de `CapacitorHttp`. */
export interface NativeHttp {
  request(options: {
    url: string;
    method: string;
    headers: Record<string, string>;
    data?: unknown;
    connectTimeout?: number;
    readTimeout?: number;
    responseType?: 'json' | 'text';
  }): Promise<{ status: number; data: unknown }>;
}

export function nativeFetch(http: NativeHttp, timeoutMs: number): FetchLike {
  return async (url, init) => {
    const response = await http.request({
      url,
      method: init.method,
      headers: init.headers,
      // Con content-type JSON, Android envía el texto tal cual (sin volver a
      // serializarlo): el cuerpo llega igual que con `fetch`.
      data: init.body,
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
      responseType: 'text',
    });
    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      json: async () =>
        typeof response.data === 'string'
          ? (JSON.parse(response.data) as unknown)
          : response.data,
    };
  };
}
