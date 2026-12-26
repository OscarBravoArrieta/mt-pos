import type { SyncPushRequest } from '@mt-pos/shared-contracts';
import {
  type DeviceCredential,
  DeviceSession,
  pairDevice,
} from './device-session';
import { type FetchLike, SyncTransportError } from './graphql-client';
import { createGraphqlSyncTransport } from './sync-transport';
import { MemoryCredentialStore as MemoryStore } from '../testing/memory-credential-store';
import { openTestDatabase } from '../testing/test-database';

const DEVICE = '0193a5c2-8c2f-7d4b-8e3a-5f6b7c8d9e0f';
const TENANT = '0193a5c2-7b1e-7c3a-9d2f-4e5a6b7c8d9e';
const CREDENTIAL: DeviceCredential = {
  deviceId: DEVICE,
  tenantId: TENANT,
  deviceSecret: 'secreto',
};

interface Call {
  readonly operation: string;
  readonly query: string;
  readonly variables: Record<string, unknown>;
  readonly authorization?: string;
}

type Reply = { status?: number; body: unknown } | Error;

/** Servidor simulado: responde según la operación y registra las llamadas. */
function fakeServer(
  handlers: Record<string, (call: Call) => Reply | Promise<Reply>>,
) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (_url, init) => {
    const { query, variables } = JSON.parse(init.body) as {
      query: string;
      variables: Record<string, unknown>;
    };
    const operation = /(?:mutation|query)\s+(\w+)/.exec(query)?.[1] ?? '';
    const call = {
      operation,
      query,
      variables,
      authorization: init.headers['authorization'],
    };
    calls.push(call);
    const reply = (await handlers[operation]?.(call)) ?? {
      status: 500,
      body: {},
    };
    if (reply instanceof Error) throw reply;
    const status = reply.status ?? 200;
    return {
      ok: status < 400,
      status,
      json: async () => reply.body,
    };
  };
  return {
    fetch,
    calls,
    count: (op: string) => calls.filter((c) => c.operation === op).length,
  };
}

const gqlError = (code: string): Reply => ({
  body: { data: null, errors: [{ message: 'x', extensions: { code } }] },
});

/** `syncServerInfo` con las capacidades dadas. */
const infoReply = (capabilities?: string[]): Reply => ({
  body: {
    data: {
      syncServerInfo: { serverTime: 'x', serverProtocolMin: 1, capabilities },
    },
  },
});

/** Llamadas a `pairDevice`, sin el `syncServerInfo` previo. */
const pairCalls = (server: { calls: Call[] }) =>
  server.calls.filter((c) => c.operation === 'PairDevice');

function tokenReply(token: string, expiresAt: string): Reply {
  return { body: { data: { deviceToken: { accessToken: token, expiresAt } } } };
}

/** Base local vacía (caja nueva o que perdió su base). */
const emptyDb = () => openTestDatabase().db;

/** Base local enrolada como la terminal `terminalId`. */
function enrolledDb(terminalId: string) {
  const { db, raw } = openTestDatabase();
  raw
    .prepare(
      'INSERT INTO terminal_config (id, terminal_id, branch_id, warehouse_id) VALUES (1, ?, ?, ?)',
    )
    .run(terminalId, 'sucursal', 'bodega');
  return db;
}

describe('pairDevice', () => {
  it('canjea el código y guarda la credencial', async () => {
    const server = fakeServer({
      PairDevice: () => ({
        body: {
          data: {
            pairDevice: {
              deviceId: DEVICE,
              tenantId: TENANT,
              deviceSecret: 'secreto',
            },
          },
        },
      }),
    });
    const store = new MemoryStore();
    const credential = await pairDevice({
      endpoint: { url: 'u', fetch: server.fetch },
      store,
      db: emptyDb(),
      code: 'K7QM-3XPD',
      platform: 'windows',
      appVersion: '0.1.0',
    });
    expect(credential).toEqual(CREDENTIAL);
    expect(store.value).toEqual(CREDENTIAL);
    expect(server.calls[0].variables).toEqual({
      input: { code: 'K7QM-3XPD', platform: 'windows', appVersion: '0.1.0' },
    });
    expect(server.calls[0].authorization).toBeUndefined();
  });

  it('manda la terminal de la base local y no guarda una credencial de otra terminal', async () => {
    const reply = (deviceId: string): Reply => ({
      body: {
        data: {
          pairDevice: { deviceId, tenantId: TENANT, deviceSecret: 's' },
        },
      },
    });
    const ok = fakeServer({
      SyncServerInfo: () => infoReply(['pairingLastLocalSeq']),
      PairDevice: () => reply(DEVICE),
    });
    const store = new MemoryStore();
    await pairDevice({
      endpoint: { url: 'u', fetch: ok.fetch },
      store,
      db: enrolledDb(DEVICE),
      code: 'K7QM-3XPD',
      platform: 'windows',
      appVersion: '0.1.0',
    });
    expect(pairCalls(ok)[0].variables).toMatchObject({
      input: { terminalId: DEVICE },
    });
    expect(store.value?.deviceId).toBe(DEVICE);

    // Un servidor que ignorara la terminal y devolviera otra: no se guarda.
    const other = fakeServer({
      SyncServerInfo: () => infoReply(['pairingLastLocalSeq']),
      PairDevice: () => reply('0193a5c2-0000-7000-8000-000000000000'),
    });
    const empty = new MemoryStore();
    await expect(
      pairDevice({
        endpoint: { url: 'u', fetch: other.fetch },
        store: empty,
        db: enrolledDb(DEVICE),
        code: 'K7QM-3XPD',
        platform: 'windows',
        appVersion: '0.1.0',
      }),
    ).rejects.toMatchObject({ kind: 'auth', code: 'PAIRING_CODE_INVALID' });
    expect(empty.value).toBeNull();
  });

  it('con base enrolada manda su último local_seq; una base vieja no guarda credencial', async () => {
    const { db, raw } = openTestDatabase();
    raw
      .prepare(
        'INSERT INTO terminal_config (id, terminal_id, branch_id, warehouse_id) VALUES (1, ?, ?, ?)',
      )
      .run(DEVICE, 'sucursal', 'bodega');
    const insert = raw.prepare(
      `INSERT INTO outbox (event_id, event_type, aggregate_type, aggregate_id, payload, protocol_version, occurred_at)
       VALUES (?, 'SaleCompleted', 'Sale', ?, '{}', 1, '2026-12-14T15:00:00Z')`,
    );
    for (const i of [1, 2, 3]) insert.run(`e${i}`, `s${i}`);
    const server = fakeServer({
      SyncServerInfo: () =>
        infoReply(['lastReceivedSeq', 'pairingLastLocalSeq']),
      PairDevice: () => gqlError('LOCAL_DATA_STALE'),
    });
    const store = new MemoryStore();
    await expect(
      pairDevice({
        endpoint: { url: 'u', fetch: server.fetch },
        store,
        db,
        code: 'K7QM-3XPD',
        platform: 'windows',
        appVersion: '0.1.0',
      }),
    ).rejects.toMatchObject({ kind: 'auth', code: 'LOCAL_DATA_STALE' });
    expect(pairCalls(server)[0].variables).toMatchObject({
      input: { terminalId: DEVICE, lastLocalSeq: 3 },
    });
    expect(store.value).toBeNull();
  });

  it('sin base enrolada no manda local_seq', async () => {
    const server = fakeServer({
      PairDevice: () => gqlError('PAIRING_CODE_INVALID'),
    });
    await pairDevice({
      endpoint: { url: 'u', fetch: server.fetch },
      store: new MemoryStore(),
      db: emptyDb(),
      code: 'K7QM-3XPD',
      platform: 'windows',
      appVersion: '0.1.0',
    }).catch(() => undefined);
    const input = (server.calls[0].variables as { input: object }).input;
    expect(input).not.toHaveProperty('lastLocalSeq');
    // Una caja nueva no necesita las capacidades: no consulta syncServerInfo.
    expect(server.count('SyncServerInfo')).toBe(0);
  });

  it('con un backend que no anuncia pairingLastLocalSeq no manda local_seq', async () => {
    const reply: Reply = {
      body: {
        data: {
          pairDevice: { deviceId: DEVICE, tenantId: TENANT, deviceSecret: 's' },
        },
      },
    };
    for (const capabilities of [[], ['otraCapacidadFutura'], undefined]) {
      const server = fakeServer({
        SyncServerInfo: () => infoReply(capabilities),
        PairDevice: () => reply,
      });
      const store = new MemoryStore();
      await pairDevice({
        endpoint: { url: 'u', fetch: server.fetch },
        store,
        db: enrolledDb(DEVICE),
        code: 'K7QM-3XPD',
        platform: 'windows',
        appVersion: '0.1.0',
      });
      const input = (pairCalls(server)[0].variables as { input: object }).input;
      expect(input).toMatchObject({ terminalId: DEVICE });
      expect(input).not.toHaveProperty('lastLocalSeq');
      expect(store.value?.deviceId).toBe(DEVICE);
    }
  });

  it('sin red para consultar las capacidades no canjea el código', async () => {
    const server = fakeServer({
      SyncServerInfo: () => new TypeError('fetch failed'),
    });
    const store = new MemoryStore();
    await expect(
      pairDevice({
        endpoint: { url: 'u', fetch: server.fetch },
        store,
        db: enrolledDb(DEVICE),
        code: 'K7QM-3XPD',
        platform: 'windows',
        appVersion: '0.1.0',
      }),
    ).rejects.toMatchObject({ kind: 'network' });
    expect(server.count('PairDevice')).toBe(0);
    expect(store.value).toBeNull();
  });

  it('un código inválido no guarda nada', async () => {
    const server = fakeServer({
      PairDevice: () => gqlError('PAIRING_CODE_INVALID'),
    });
    const store = new MemoryStore();
    await expect(
      pairDevice({
        endpoint: { url: 'u', fetch: server.fetch },
        store,
        db: emptyDb(),
        code: 'ZZZZ-ZZZZ',
        platform: 'windows',
        appVersion: '0.1.0',
      }),
    ).rejects.toMatchObject({ kind: 'auth', code: 'PAIRING_CODE_INVALID' });
    expect(store.value).toBeNull();
  });
});

describe('DeviceSession', () => {
  let now = new Date('2026-12-09T15:00:00Z');
  const clock = () => now;
  const advance = (ms: number) => {
    now = new Date(now.getTime() + ms);
  };
  beforeEach(() => {
    now = new Date('2026-12-09T15:00:00Z');
  });

  function session(
    server: ReturnType<typeof fakeServer>,
    store = new MemoryStore(CREDENTIAL),
  ) {
    return {
      store,
      session: new DeviceSession({
        endpoint: { url: 'u', fetch: server.fetch },
        store,
        appVersion: '0.1.0',
        now: clock,
      }),
    };
  }

  it('pide el token con el secreto y lo reutiliza mientras esté vigente', async () => {
    let n = 0;
    const server = fakeServer({
      DeviceToken: () => tokenReply(`t${++n}`, '2026-12-09T15:15:00Z'),
    });
    const { session: s } = session(server);
    await expect(s.accessToken()).resolves.toBe('t1');
    expect(server.calls[0].variables).toEqual({
      input: { deviceId: DEVICE, deviceSecret: 'secreto', appVersion: '0.1.0' },
    });
    advance(13 * 60_000);
    await expect(s.accessToken()).resolves.toBe('t1');
    // A menos de un minuto del vencimiento, pide otro.
    advance(60_000 + 1);
    await expect(s.accessToken()).resolves.toBe('t2');
    expect(server.count('DeviceToken')).toBe(2);
  });

  it('pedidos simultáneos comparten una sola petición', async () => {
    const server = fakeServer({
      DeviceToken: () => tokenReply('t1', '2026-12-09T15:15:00Z'),
    });
    const { session: s } = session(server);
    const tokens = await Promise.all([
      s.accessToken(),
      s.accessToken(),
      s.accessToken(),
    ]);
    expect(tokens).toEqual(['t1', 't1', 't1']);
    expect(server.count('DeviceToken')).toBe(1);
  });

  it('sin credencial: error de autenticación NOT_PAIRED, sin ir a la red', async () => {
    const server = fakeServer({});
    const { session: s } = session(server, new MemoryStore(null));
    await expect(s.accessToken()).rejects.toMatchObject({
      kind: 'auth',
      code: 'NOT_PAIRED',
    });
    expect(server.calls).toHaveLength(0);
  });

  it('credencial ilegible: error de autenticación CREDENTIAL_UNREADABLE, sin ir a la red ni tocarla', async () => {
    const server = fakeServer({});
    const store = new MemoryStore(CREDENTIAL);
    store.unreadable = true;
    const { session: s } = session(server, store);
    await expect(s.accessToken()).rejects.toMatchObject({
      kind: 'auth',
      code: 'CREDENTIAL_UNREADABLE',
    });
    expect(server.calls).toHaveLength(0);
    expect(store.value).toEqual(CREDENTIAL);
    expect(store.rejectedValue).toBeNull();
  });

  it('archivo de la credencial ocupado: CREDENTIAL_BUSY, sin ir a la red ni tocarla', async () => {
    const server = fakeServer({});
    const store = new MemoryStore(CREDENTIAL);
    store.busy = true;
    const { session: s } = session(server, store);
    await expect(s.accessToken()).rejects.toMatchObject({
      kind: 'auth',
      code: 'CREDENTIAL_BUSY',
    });
    expect(server.calls).toHaveLength(0);
    expect(store.value).toEqual(CREDENTIAL);
    expect(store.rejectedValue).toBeNull();
  });

  it('secreto rechazado: aparta la credencial como rechazada (hay que emparejar de nuevo)', async () => {
    const server = fakeServer({
      DeviceToken: () => gqlError('DEVICE_AUTH_FAILED'),
    });
    const { session: s, store } = session(server);
    await expect(s.accessToken()).rejects.toMatchObject({
      kind: 'auth',
      code: 'DEVICE_AUTH_FAILED',
    });
    expect(store.value).toBeNull();
    expect(store.rejectedValue).toEqual(CREDENTIAL);
  });

  it('si la caja se emparejó de nuevo mientras se rechazaba el secreto viejo, conserva la nueva', async () => {
    const store = new MemoryStore(CREDENTIAL);
    const fresh = { ...CREDENTIAL, deviceSecret: 'nuevo' };
    const server = fakeServer({
      DeviceToken: () => {
        // El emparejamiento nuevo llega antes que el rechazo del viejo.
        store.value = fresh;
        return gqlError('DEVICE_AUTH_FAILED');
      },
    });
    const { session: s } = session(server, store);
    await expect(s.accessToken()).rejects.toMatchObject({
      code: 'DEVICE_AUTH_FAILED',
    });
    expect(store.value).toEqual(fresh);
    expect(store.rejectedValue).toBeNull();
  });

  it('sin red: falla de red y la credencial se conserva', async () => {
    const server = fakeServer({ DeviceToken: () => new Error('ECONNREFUSED') });
    const { session: s, store } = session(server);
    await expect(s.accessToken()).rejects.toMatchObject({ kind: 'network' });
    expect(store.value).toEqual(CREDENTIAL);
  });

  describe('credencial negada que no se pudo apartar', () => {
    /** Almacén cuyo `reject` falla mientras `locked` (archivo bloqueado). */
    function lockedStore() {
      const store = new MemoryStore(CREDENTIAL);
      const reject = store.reject.bind(store);
      const state = { locked: true };
      store.reject = async (secret: string) => {
        if (state.locked) throw new Error('EBUSY');
        return reject(secret);
      };
      return { store, state };
    }

    it('no vuelve a pedir token con ella: rechaza sin red y reintenta apartarla', async () => {
      const server = fakeServer({
        DeviceToken: () => gqlError('DEVICE_AUTH_FAILED'),
      });
      const { store, state } = lockedStore();
      const { session: s } = session(server, store);
      await expect(s.accessToken()).rejects.toMatchObject({
        code: 'DEVICE_AUTH_FAILED',
      });
      expect(s.isDenied(CREDENTIAL)).toBe(true);
      await expect(s.accessToken()).rejects.toMatchObject({
        code: 'DEVICE_AUTH_FAILED',
      });
      expect(server.count('DeviceToken')).toBe(1);
      // Se libera el archivo: la aparta sin ir a la red.
      state.locked = false;
      await s.setAsideDenied();
      expect(store.value).toBeNull();
      expect(store.rejectedValue).toEqual(CREDENTIAL);
      expect(s.isDenied(CREDENTIAL)).toBe(false);
      expect(server.count('DeviceToken')).toBe(1);
    });

    it('si apartarla no pudo leer la activa, sigue recordando el secreto negado', async () => {
      const server = fakeServer({
        DeviceToken: () => gqlError('DEVICE_AUTH_FAILED'),
      });
      const { store, state } = lockedStore();
      const { session: s } = session(server, store);
      await expect(s.accessToken()).rejects.toMatchObject({
        code: 'DEVICE_AUTH_FAILED',
      });
      // Bloqueado también para leer: `reject` sale sin lanzar y sin apartar.
      state.locked = false;
      store.unreadable = true;
      await s.setAsideDenied();
      store.unreadable = false;
      expect(store.value).toEqual(CREDENTIAL);
      expect(s.isDenied(CREDENTIAL)).toBe(true);
      await expect(s.accessToken()).rejects.toMatchObject({
        code: 'DEVICE_AUTH_FAILED',
      });
      expect(server.count('DeviceToken')).toBe(1);
    });

    it('recoverRejected la prueba en su lugar; si el servidor la acepta, vuelve a servir con su token', async () => {
      let denied = true;
      const server = fakeServer({
        DeviceToken: () =>
          denied
            ? gqlError('DEVICE_AUTH_FAILED')
            : tokenReply('t1', '2026-12-09T15:15:00Z'),
      });
      const { store } = lockedStore();
      const { session: s } = session(server, store);
      await expect(s.accessToken()).rejects.toMatchObject({
        code: 'DEVICE_AUTH_FAILED',
      });
      await expect(s.recoverRejected(DEVICE)).resolves.toBe(false);
      expect(s.isDenied(CREDENTIAL)).toBe(true);
      denied = false;
      await expect(s.recoverRejected(DEVICE)).resolves.toBe(true);
      expect(s.isDenied(CREDENTIAL)).toBe(false);
      await expect(s.accessToken()).resolves.toBe('t1');
      expect(server.count('DeviceToken')).toBe(3);
    });

    it('emparejar (invalidate) la olvida', async () => {
      const server = fakeServer({
        DeviceToken: () => gqlError('DEVICE_AUTH_FAILED'),
      });
      const { store } = lockedStore();
      const { session: s } = session(server, store);
      await expect(s.accessToken()).rejects.toMatchObject({
        code: 'DEVICE_AUTH_FAILED',
      });
      s.invalidate();
      expect(s.isDenied(CREDENTIAL)).toBe(false);
    });
  });

  describe('recoverRejected', () => {
    it('con la activa ocupada no prueba la rechazada ni va a la red', async () => {
      const server = fakeServer({
        DeviceToken: () => tokenReply('t1', '2026-12-09T15:15:00Z'),
      });
      const active = { ...CREDENTIAL, deviceSecret: 'nuevo' };
      const store = new MemoryStore(active, CREDENTIAL);
      store.busy = true;
      const { session: s } = session(server, store);
      await expect(s.recoverRejected(DEVICE)).resolves.toBe(false);
      expect(server.calls).toHaveLength(0);
      expect(store.value).toEqual(active);
      expect(store.rejectedValue).toEqual(CREDENTIAL);
    });

    it('si el servidor acepta de nuevo la rechazada, la activa y deja su token listo', async () => {
      const server = fakeServer({
        DeviceToken: () => tokenReply('t1', '2026-12-09T15:15:00Z'),
      });
      const store = new MemoryStore(null, CREDENTIAL);
      const { session: s } = session(server, store);
      await expect(s.recoverRejected(DEVICE)).resolves.toBe(true);
      expect(store.value).toEqual(CREDENTIAL);
      expect(store.rejectedValue).toBeNull();
      expect(server.calls[0].variables).toEqual({
        input: {
          deviceId: DEVICE,
          deviceSecret: 'secreto',
          appVersion: '0.1.0',
        },
      });
      // El token de la recuperación sirve: no pide otro.
      await expect(s.accessToken()).resolves.toBe('t1');
      expect(server.count('DeviceToken')).toBe(1);
    });

    it('si el servidor la sigue negando, la conserva para otro intento', async () => {
      const server = fakeServer({
        DeviceToken: () => gqlError('DEVICE_AUTH_FAILED'),
      });
      const store = new MemoryStore(null, CREDENTIAL);
      const { session: s } = session(server, store);
      await expect(s.recoverRejected(DEVICE)).resolves.toBe(false);
      expect(store.value).toBeNull();
      expect(store.rejectedValue).toEqual(CREDENTIAL);
    });

    it('sin rechazada, o de otra terminal que la base local, no va a la red', async () => {
      const server = fakeServer({});
      const { session: none } = session(server, new MemoryStore(null));
      await expect(none.recoverRejected(DEVICE)).resolves.toBe(false);
      const other = new MemoryStore(null, CREDENTIAL);
      const { session: s } = session(server, other);
      await expect(
        s.recoverRejected('0193a5c2-0000-7000-8000-000000000099'),
      ).resolves.toBe(false);
      expect(server.calls).toHaveLength(0);
      expect(other.rejectedValue).toEqual(CREDENTIAL);
    });

    it('sin base enrolada no la prueba: una caja sin su base se enrola como terminal nueva', async () => {
      const server = fakeServer({});
      const store = new MemoryStore(null, CREDENTIAL);
      const { session: s } = session(server, store);
      await expect(s.recoverRejected(null)).resolves.toBe(false);
      expect(server.calls).toHaveLength(0);
      expect(store.value).toBeNull();
    });

    it('si la caja se empareja mientras se pide el token de la rechazada, ese token no queda en caché', async () => {
      let n = 0;
      const store = new MemoryStore(null, CREDENTIAL);
      let s: DeviceSession | null = null;
      const server = fakeServer({
        DeviceToken: async () => {
          if (++n === 1) {
            // pair(): guarda la nueva e invalida el token mientras el
            // servidor responde a la rechazada.
            await store.save({ ...CREDENTIAL, deviceSecret: 'nuevo' });
            s?.invalidate();
          }
          return tokenReply(`t${n}`, '2026-12-09T15:15:00Z');
        },
      });
      const created = session(server, store).session;
      s = created;
      await expect(created.recoverRejected(DEVICE)).resolves.toBe(false);
      await expect(created.accessToken()).resolves.toBe('t2');
      expect(server.calls[1].variables).toMatchObject({
        input: { deviceSecret: 'nuevo' },
      });
    });

    it('si la caja se emparejó de nuevo mientras tanto, gana la credencial nueva', async () => {
      const store = new MemoryStore(null, CREDENTIAL);
      const fresh = { ...CREDENTIAL, deviceSecret: 'nuevo' };
      const server = fakeServer({
        DeviceToken: () => {
          // pairDevice guarda la nueva (y descarta la rechazada) en medio.
          void store.save(fresh);
          return tokenReply('t1', '2026-12-09T15:15:00Z');
        },
      });
      const { session: s } = session(server, store);
      await expect(s.recoverRejected(DEVICE)).resolves.toBe(false);
      expect(store.value).toEqual(fresh);
      expect(store.rejectedValue).toBeNull();
    });

    it('sin red: lanza error de red y conserva la rechazada', async () => {
      const server = fakeServer({
        DeviceToken: () => new Error('ECONNREFUSED'),
      });
      const store = new MemoryStore(null, CREDENTIAL);
      const { session: s } = session(server, store);
      await expect(s.recoverRejected(DEVICE)).rejects.toMatchObject({
        kind: 'network',
      });
      expect(store.rejectedValue).toEqual(CREDENTIAL);
      expect(store.value).toBeNull();
    });
  });
});

describe('createGraphqlSyncTransport con token', () => {
  const request: SyncPushRequest = {
    terminalId: DEVICE,
    deviceSentAt: '2026-12-09T15:00:00Z',
    appVersion: '0.1.0',
    protocolVersion: 1,
    events: [],
  };
  const pushOk: Reply = {
    body: {
      data: {
        syncPush: { serverTime: 'x', serverProtocolMin: 1, results: [] },
      },
    },
  };

  function auth(tokens: string[]) {
    const issued = [...tokens];
    let current: string | null = null;
    return {
      invalidations: 0,
      async accessToken() {
        current ??= issued.shift() ?? 'agotado';
        return current;
      },
      invalidate() {
        this.invalidations++;
        current = null;
      },
    };
  }

  it('envía syncPush con Authorization: Bearer', async () => {
    const server = fakeServer({ SyncPush: () => pushOk });
    const provider = auth(['t1']);
    const transport = createGraphqlSyncTransport({
      url: 'u',
      fetch: server.fetch,
      auth: provider,
    });
    await transport.push(request);
    expect(server.calls[0].authorization).toBe('Bearer t1');
  });

  it('si el servidor rechaza el token, pide otro y reintenta una sola vez', async () => {
    const server = fakeServer({
      SyncPush: (call) =>
        call.authorization === 'Bearer t2'
          ? pushOk
          : gqlError('UNAUTHENTICATED'),
    });
    const provider = auth(['t1', 't2']);
    const transport = createGraphqlSyncTransport({
      url: 'u',
      fetch: server.fetch,
      auth: provider,
    });
    await expect(transport.push(request)).resolves.toMatchObject({
      serverProtocolMin: 1,
    });
    expect(provider.invalidations).toBe(1);

    // Si el segundo también se rechaza, no insiste: error de autenticación.
    const always = fakeServer({ SyncPush: () => gqlError('UNAUTHENTICATED') });
    const p2 = auth(['a', 'b', 'c']);
    await expect(
      createGraphqlSyncTransport({
        url: 'u',
        fetch: always.fetch,
        auth: p2,
      }).push(request),
    ).rejects.toMatchObject({ kind: 'auth', code: 'UNAUTHENTICATED' });
    expect(always.count('SyncPush')).toBe(2);
  });

  it('un lote de otra terminal (FORBIDDEN) es error de autenticación, sin reintento', async () => {
    const server = fakeServer({ SyncPush: () => gqlError('FORBIDDEN') });
    const transport = createGraphqlSyncTransport({
      url: 'u',
      fetch: server.fetch,
      auth: auth(['t1']),
    });
    const error = await transport.push(request).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SyncTransportError);
    expect(error).toMatchObject({ kind: 'auth', code: 'FORBIDDEN' });
    expect(server.count('SyncPush')).toBe(1);
  });

  it('pide lastReceivedSeq en push y pull solo si el servidor lo anunció', async () => {
    let capabilities: string[] | undefined;
    const server = fakeServer({
      SyncServerInfo: () => infoReply(capabilities),
      SyncPush: () => pushOk,
      SyncPull: () => ({
        body: {
          data: {
            syncPull: {
              serverTime: 'x',
              toVersion: '0',
              hasMore: false,
              changes: [],
            },
          },
        },
      }),
    });
    const transport = createGraphqlSyncTransport({
      url: 'u',
      fetch: server.fetch,
      auth: auth(['t1']),
    });
    const asksSeq = async () => {
      await transport.push(request);
      await transport.pull({ terminalId: DEVICE, sinceVersion: '0' });
      const [push, pull] = server.calls.slice(-2);
      return [push.query, pull.query].map((q) => q.includes('lastReceivedSeq'));
    };

    // Antes del primer latido no sabe qué acepta el servidor: no lo pide.
    expect(await asksSeq()).toEqual([false, false]);

    capabilities = ['lastReceivedSeq', 'pairingLastLocalSeq'];
    await transport.serverInfo();
    expect(server.calls.at(-1)?.query).toContain('capabilities');
    expect(await asksSeq()).toEqual([true, true]);

    // Un backend anterior (sin la capacidad): deja de pedirlo.
    capabilities = undefined;
    await transport.serverInfo();
    expect(await asksSeq()).toEqual([false, false]);
  });

  it('si falla el latido conserva las capacidades conocidas', async () => {
    let online = true;
    const server = fakeServer({
      SyncServerInfo: () =>
        online ? infoReply(['lastReceivedSeq']) : new TypeError('fetch failed'),
      SyncPush: () => pushOk,
    });
    const transport = createGraphqlSyncTransport({
      url: 'u',
      fetch: server.fetch,
      auth: auth(['t1']),
    });
    await transport.serverInfo();
    online = false;
    await expect(transport.serverInfo()).rejects.toBeDefined();
    await transport.push(request);
    expect(server.calls.at(-1)?.query).toContain('lastReceivedSeq');
  });

  it('syncServerInfo no lleva token: el reloj se mide aunque no esté emparejada', async () => {
    const server = fakeServer({
      SyncServerInfo: () => ({
        body: {
          data: { syncServerInfo: { serverTime: 'x', serverProtocolMin: 1 } },
        },
      }),
    });
    const provider = {
      accessToken: async () => {
        throw new Error('no debería pedir token');
      },
      invalidate: () => undefined,
    };
    const transport = createGraphqlSyncTransport({
      url: 'u',
      fetch: server.fetch,
      auth: provider,
    });
    await expect(transport.serverInfo()).resolves.toMatchObject({
      serverProtocolMin: 1,
    });
    expect(server.calls[0].authorization).toBeUndefined();
  });
});
