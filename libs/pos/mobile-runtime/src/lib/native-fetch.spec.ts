import { nativeFetch, type NativeHttp } from './native-fetch';

describe('nativeFetch', () => {
  it('manda el cuerpo tal cual con los tiempos nativos y lee el JSON de texto', async () => {
    const calls: Parameters<NativeHttp['request']>[0][] = [];
    const http: NativeHttp = {
      request: async (options) => {
        calls.push(options);
        return { status: 200, data: '{"data":{"ok":true}}' };
      },
    };
    const body = JSON.stringify({ query: '{ ok }', variables: { n: 1.5 } });
    const response = await nativeFetch(http, 30_000)(
      'https://api.test/graphql',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      },
    );
    expect(calls).toEqual([
      {
        url: 'https://api.test/graphql',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        data: body,
        connectTimeout: 30_000,
        readTimeout: 30_000,
        responseType: 'text',
      },
    ]);
    expect(response.ok).toBe(true);
    expect(await response.json()).toEqual({ data: { ok: true } });
  });

  it('un 4xx no es ok pero conserva el cuerpo de GraphQL; sin red, rechaza', async () => {
    const errors = { errors: [{ extensions: { code: 'UNAUTHENTICATED' } }] };
    const http: NativeHttp = {
      request: async () => ({ status: 401, data: errors }),
    };
    const init = { method: 'POST', headers: {}, body: '{}' };
    const response = await nativeFetch(http, 1_000)('https://api.test', init);
    expect(response.ok).toBe(false);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(errors);

    const offline: NativeHttp = {
      request: async () => {
        throw new Error('Unable to resolve host');
      },
    };
    await expect(
      nativeFetch(offline, 1_000)('https://api.test', init),
    ).rejects.toThrow(/resolve host/);
  });
});
