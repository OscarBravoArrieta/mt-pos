import {
  ClientCache,
  type ClientCacheOptions,
  clientCacheOptionsFromEnv,
  DEFAULT_CLIENT_CACHE_OPTIONS,
} from './client-cache';

/** Cliente falso: registra cuándo se creó y si se cerró. */
interface FakeClient {
  readonly tenant: string;
  readonly serial: number;
  closed: boolean;
}

const GRACE = 1_000;

function setup(
  options: Partial<ClientCacheOptions> = {},
  overrides: {
    create?: (key: string) => Promise<FakeClient>;
    dispose?: (client: FakeClient) => Promise<void>;
  } = {},
) {
  let serial = 0;
  const created: string[] = [];
  const disposed: string[] = [];
  const disposeErrors: string[] = [];
  const cache = new ClientCache<FakeClient>(
    { maxClients: 2, evictionGraceMs: GRACE, ...options },
    {
      create:
        overrides.create ??
        (async (tenant) => {
          created.push(tenant);
          return { tenant, serial: ++serial, closed: false };
        }),
      dispose:
        overrides.dispose ??
        (async (client) => {
          client.closed = true;
          disposed.push(client.tenant);
        }),
      onDisposeError: (tenant) => disposeErrors.push(tenant),
    },
  );
  return { cache, created, disposed, disposeErrors };
}

/** Deja correr las promesas pendientes (los cierres son asíncronos). */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('ClientCache', () => {
  it('reutiliza el cliente de un tenant', async () => {
    const { cache, created } = setup();
    const a1 = await cache.get('a');
    const a2 = await cache.get('a');
    expect(a1).toBe(a2);
    expect(created).toEqual(['a']);
  });

  it('dos pedidos simultáneos del mismo tenant crean un solo cliente', async () => {
    const { cache, created } = setup();
    const [a1, a2] = await Promise.all([cache.get('a'), cache.get('a')]);
    expect(a1).toBe(a2);
    expect(created).toEqual(['a']);
  });

  it('al pasar el tope desaloja el menos usado, no el más viejo', async () => {
    const { cache } = setup();
    await cache.get('a');
    await cache.get('b');
    await cache.get('a'); // a pasa a ser el más reciente
    await cache.get('c'); // desaloja b
    expect(cache.stats()).toEqual({ active: 2, retiring: 1 });
    const b = await cache.get('b'); // vuelve dentro del margen: lo revive
    expect(b.closed).toBe(false);
    expect(cache.stats()).toEqual({ active: 2, retiring: 1 }); // ahora espera a
  });

  it('cierra el desalojado solo al vencer el margen de gracia', async () => {
    const { cache, disposed } = setup({ maxClients: 1 });
    const a = await cache.get('a');
    await cache.get('b');
    vi.advanceTimersByTime(GRACE - 1);
    await flush();
    expect(a.closed).toBe(false); // una petición en curso aún puede usarlo
    vi.advanceTimersByTime(1);
    await flush();
    expect(a.closed).toBe(true);
    expect(disposed).toEqual(['a']);
    expect(cache.stats()).toEqual({ active: 1, retiring: 0 });
  });

  it('un tenant que vuelve dentro del margen reutiliza su cliente', async () => {
    const { cache, created } = setup({ maxClients: 1 });
    const a = await cache.get('a');
    await cache.get('b'); // desaloja a
    vi.advanceTimersByTime(GRACE / 2);
    const again = await cache.get('a'); // revive a, desaloja b
    expect(again).toBe(a);
    vi.advanceTimersByTime(GRACE);
    await flush();
    expect(a.closed).toBe(false); // se canceló su cierre
    expect(created).toEqual(['a', 'b']);
  });

  it('un tenant que vuelve después del margen recibe un cliente nuevo', async () => {
    const { cache, created } = setup({ maxClients: 1 });
    const a = await cache.get('a');
    await cache.get('b');
    vi.advanceTimersByTime(GRACE);
    await flush();
    const fresh = await cache.get('a');
    expect(fresh).not.toBe(a);
    expect(created).toEqual(['a', 'b', 'a']);
  });

  it('mantiene el tope con muchos tenants', async () => {
    const { cache, disposed } = setup({ maxClients: 3 });
    for (let i = 0; i < 50; i++) await cache.get(`t${i}`);
    expect(cache.stats().active).toBe(3);
    vi.advanceTimersByTime(GRACE);
    await flush();
    expect(cache.stats()).toEqual({ active: 3, retiring: 0 });
    expect(disposed).toHaveLength(47);
  });

  it('una creación fallida no queda en caché y el siguiente pedido reintenta', async () => {
    let attempts = 0;
    const { cache } = setup(
      {},
      {
        create: async (tenant) => {
          attempts++;
          if (attempts === 1) throw new Error('resolver caído');
          return { tenant, serial: attempts, closed: false };
        },
      },
    );
    await expect(cache.get('a')).rejects.toThrow('resolver caído');
    expect(cache.stats().active).toBe(0);
    await expect(cache.get('a')).resolves.toMatchObject({ tenant: 'a' });
  });

  it('un error síncrono al crear también se reintenta', async () => {
    let attempts = 0;
    const { cache } = setup(
      {},
      {
        create: (tenant) => {
          attempts++;
          if (attempts === 1) throw new Error('síncrono');
          return Promise.resolve({ tenant, serial: attempts, closed: false });
        },
      },
    );
    await expect(cache.get('a')).rejects.toThrow('síncrono');
    await expect(cache.get('a')).resolves.toMatchObject({ tenant: 'a' });
  });

  it('desalojar un cliente que falló al crearse no intenta cerrarlo', async () => {
    const { cache, disposed, disposeErrors } = setup(
      { maxClients: 1 },
      {
        create: async (tenant) => {
          if (tenant === 'a') throw new Error('sin base');
          return { tenant, serial: 1, closed: false };
        },
      },
    );
    const failing = cache.get('a');
    await cache.get('b'); // desaloja a antes de que se resuelva su fallo
    await expect(failing).rejects.toThrow('sin base');
    vi.advanceTimersByTime(GRACE);
    await flush();
    expect(disposed).toEqual([]);
    expect(disposeErrors).toEqual([]);
  });

  it('un cierre fallido se informa y el caché sigue funcionando', async () => {
    const { cache, disposeErrors } = setup(
      { maxClients: 1 },
      {
        dispose: async () => {
          throw new Error('pool roto');
        },
      },
    );
    await cache.get('a');
    await cache.get('b');
    vi.advanceTimersByTime(GRACE);
    await flush();
    expect(disposeErrors).toEqual(['a']);
    await expect(cache.get('c')).resolves.toMatchObject({ tenant: 'c' });
  });

  it('close cierra los activos y los que esperaban su margen, y rechaza pedidos nuevos', async () => {
    const { cache, disposed } = setup({ maxClients: 1 });
    await cache.get('a');
    await cache.get('b'); // a queda esperando su margen
    await cache.close();
    expect(disposed.sort()).toEqual(['a', 'b']);
    expect(cache.stats()).toEqual({ active: 0, retiring: 0 });
    vi.advanceTimersByTime(GRACE);
    await flush();
    expect(disposed).toHaveLength(2); // el temporizador de a se canceló
    await expect(cache.get('c')).rejects.toThrow('ya se cerró');
  });

  it('rechaza opciones que dejarían el caché sin tope', () => {
    const hooks = {
      create: async () => ({}),
      dispose: async () => undefined,
    };
    for (const options of [
      { maxClients: 0, evictionGraceMs: 0 },
      { maxClients: 1.5, evictionGraceMs: 0 },
      { maxClients: Number.NaN, evictionGraceMs: 0 },
      { maxClients: 1, evictionGraceMs: -1 },
    ]) {
      expect(() => new ClientCache(options, hooks)).toThrow(RangeError);
    }
  });
});

describe('clientCacheOptionsFromEnv', () => {
  it('usa los valores por defecto si no hay variables', () => {
    expect(clientCacheOptionsFromEnv({})).toEqual(DEFAULT_CLIENT_CACHE_OPTIONS);
    expect(clientCacheOptionsFromEnv({ TENANT_MAX_CLIENTS: ' ' })).toEqual(
      DEFAULT_CLIENT_CACHE_OPTIONS,
    );
  });

  it('lee el tope y el margen', () => {
    expect(
      clientCacheOptionsFromEnv({
        TENANT_MAX_CLIENTS: '60',
        TENANT_CLIENT_EVICTION_GRACE_MS: '5000',
      }),
    ).toEqual({ maxClients: 60, evictionGraceMs: 5000 });
  });

  it('detiene el arranque ante un valor inválido', () => {
    for (const value of ['0', '-5', '1.5', 'cien', '1e3']) {
      expect(() =>
        clientCacheOptionsFromEnv({ TENANT_MAX_CLIENTS: value }),
      ).toThrow(RangeError);
    }
  });
});
