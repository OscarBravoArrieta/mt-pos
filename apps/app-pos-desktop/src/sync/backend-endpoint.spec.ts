import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BackendConfigError, resolveGraphqlUrl } from './backend-endpoint';

describe('resolveGraphqlUrl', () => {
  let dir: string;
  let configFile: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mt-pos-endpoint-'));
    configFile = join(dir, 'backend.json');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const writeConfig = (content: string) => writeFileSync(configFile, content);

  it('en desarrollo usa POS_BACKEND_URL', () => {
    const url = resolveGraphqlUrl({
      isPackaged: false,
      envUrl: ' http://localhost:3000/api/graphql ',
      configFile,
    });
    expect(url?.href).toBe('http://localhost:3000/api/graphql');
  });

  it('en desarrollo sin variable lee backend.json', () => {
    writeConfig(
      JSON.stringify({ graphqlUrl: 'https://api.ejemplo.co/api/graphql' }),
    );
    const url = resolveGraphqlUrl({
      isPackaged: false,
      envUrl: '',
      configFile,
    });
    expect(url?.href).toBe('https://api.ejemplo.co/api/graphql');
  });

  it('instalada ignora la variable de entorno', () => {
    writeConfig(
      JSON.stringify({ graphqlUrl: 'https://api.ejemplo.co/api/graphql' }),
    );
    const url = resolveGraphqlUrl({
      isPackaged: true,
      envUrl: 'http://localhost:9999/api/graphql',
      configFile,
    });
    expect(url?.host).toBe('api.ejemplo.co');
  });

  it('sin configuración devuelve null', () => {
    expect(
      resolveGraphqlUrl({ isPackaged: true, envUrl: undefined, configFile }),
    ).toBeNull();
    expect(
      resolveGraphqlUrl({ isPackaged: false, envUrl: undefined, configFile }),
    ).toBeNull();
  });

  it.each([
    ['http://api.ejemplo.co/api/graphql', 'HTTPS'],
    ['http://192.168.1.10:3000/api/graphql', 'HTTPS'],
    ['ftp://localhost/api', 'HTTPS'],
    ['https://usuario:clave@api.ejemplo.co/api/graphql', 'credenciales'],
    ['no es una url', 'no es válida'],
  ])('rechaza %s', (raw, message) => {
    expect(() =>
      resolveGraphqlUrl({ isPackaged: false, envUrl: raw, configFile }),
    ).toThrow(message);
  });

  it('acepta http solo en localhost y 127.0.0.1', () => {
    for (const raw of [
      'http://localhost:3000/api/graphql',
      'http://127.0.0.1:3000/api/graphql',
    ]) {
      expect(
        resolveGraphqlUrl({ isPackaged: false, envUrl: raw, configFile }),
      ).not.toBeNull();
    }
  });

  it('rechaza un backend.json dañado o sin graphqlUrl', () => {
    writeConfig('{ no es json');
    expect(() =>
      resolveGraphqlUrl({ isPackaged: true, envUrl: undefined, configFile }),
    ).toThrow(BackendConfigError);

    writeConfig(JSON.stringify({ url: 'https://api.ejemplo.co' }));
    expect(() =>
      resolveGraphqlUrl({ isPackaged: true, envUrl: undefined, configFile }),
    ).toThrow('graphqlUrl');
  });
});
