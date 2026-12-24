import { newId } from '@mt-pos/shared-domain';
import { CredentialBusyError, type DeviceCredential } from './device-session';
import type { FetchLike } from './graphql-client';
import { appendToOutbox } from './outbox';
import { normalizePairingInput } from './sync-bridge';
import { BUSY_NOTICE_AFTER_MS, SyncRunner } from './sync-runner';
import { MemoryCredentialStore as MemoryStore } from '../testing/memory-credential-store';
import { openTestDatabase } from '../testing/test-database';

const DEVICE = '0193a5c2-8c2f-7d4b-8e3a-5f6b7c8d9e0f';
const TENANT = '0193a5c2-7b1e-7c3a-9d2f-4e5a6b7c8d9e';
const NOW = new Date('2026-12-11T15:00:00Z');
/** Reloj de la caja y del servidor simulado; las pruebas pueden avanzarlo. */
let clockNow = NOW;
const advance = (ms: number) => {
  clockNow = new Date(clockNow.getTime() + ms);
};
/** Azar de las esperas largas; 0,5 las deja exactas. */
let random = 0.5;
beforeEach(() => {
  clockNow = NOW;
  random = 0.5;
});

type Reply = { status?: number; body: unknown } | Error;

/** Servidor simulado por operación de GraphQL. */
function fakeServer(
  handlers: Record<
    string,
    (variables: never, query: string) => Reply | Promise<Reply>
  >,
) {
  const calls: string[] = [];
  const fetch: FetchLike = async (_url, init) => {
    const { query, variables } = JSON.parse(init.body) as {
      query: string;
      variables: never;
    };
    const operation = /(?:mutation|query)\s+(\w+)/.exec(query)?.[1] ?? '';
    calls.push(operation);
    const reply = (await handlers[operation]?.(variables, query)) ?? {
      status: 500,
      body: {},
    };
    if (reply instanceof Error) throw reply;
    const status = reply.status ?? 200;
    // Como GraphQL: los campos opcionales solo vuelven si la consulta los
    // pidió.
    const body = JSON.parse(
      JSON.stringify(reply.body, (key, value: unknown) =>
        (key === 'lastReceivedSeq' || key === 'staleClearedAt') &&
        !query.includes(key)
          ? undefined
          : value,
      ),
    );
    return { ok: status < 400, status, json: async () => body };
  };
  return { fetch, calls };
}

const gqlError = (code: string): Reply => ({
  body: { data: null, errors: [{ message: 'x', extensions: { code } }] },
});

const ONLINE = {
  SyncServerInfo: (): Reply => ({
    body: {
      data: {
        syncServerInfo: {
          serverTime: clockNow.toISOString(),
          serverProtocolMin: 1,
          capabilities: [
            'lastReceivedSeq',
            'pairingLastLocalSeq',
            'staleBaseClearance',
          ],
        },
      },
    },
  }),
  DeviceToken: (): Reply => ({
    body: {
      data: {
        deviceToken: {
          accessToken: 'jwt',
          expiresAt: new Date(NOW.getTime() + 15 * 60_000).toISOString(),
        },
      },
    },
  }),
  SyncPull: (variables: { input: { sinceVersion: string } }): Reply => ({
    body: {
      data: {
        syncPull: {
          serverTime: clockNow.toISOString(),
          toVersion: '1',
          hasMore: false,
          changes:
            variables.input.sinceVersion === '0'
              ? [
                  {
                    version: '1',
                    entity: 'Terminal',
                    entityId: DEVICE,
                    data: {
                      branchId: '0193a3e0-0000-7000-8000-00000000b001',
                      warehouseId: '0193a3e0-0000-7000-8000-00000000b002',
                      active: true,
                    },
                  },
                ]
              : [],
        },
      },
    },
  }),
  SyncPush: (variables: {
    input: { events: { eventId: string }[] };
  }): Reply => ({
    body: {
      data: {
        syncPush: {
          serverTime: clockNow.toISOString(),
          serverProtocolMin: 1,
          results: variables.input.events.map((e) => ({
            eventId: e.eventId,
            status: 'APPLIED',
          })),
        },
      },
    },
  }),
};

/**
 * Temporizador manual: guarda lo programado sin correrlo. `run()` lo dispara
 * a mano; `pending()` da lo que sigue vivo (ni cancelado ni disparado).
 */
function manualSchedule() {
  const scheduled: {
    run: () => void;
    ms: number;
    cancelled: boolean;
    fired: boolean;
  }[] = [];
  return {
    scheduled,
    schedule: (run: () => void, ms: number) => {
      const entry = {
        run: () => {
          entry.fired = true;
          run();
        },
        ms,
        cancelled: false,
        fired: false,
      };
      scheduled.push(entry);
      return {
        cancel: () => {
          entry.cancelled = true;
        },
      };
    },
    last: () => scheduled[scheduled.length - 1],
    pending: () => scheduled.filter((e) => !e.cancelled && !e.fired),
  };
}

async function sell(
  db: ReturnType<typeof openTestDatabase>['db'],
  count: number,
) {
  await db.transaction(async (tx) => {
    for (let i = 0; i < count; i++) {
      await appendToOutbox(
        tx,
        { terminalId: DEVICE, now: () => NOW },
        {
          eventType: 'SaleCompleted',
          aggregateType: 'Sale',
          aggregateId: newId(),
          payload: { n: i },
        },
      );
    }
  });
}

function setup(
  handlers: Record<
    string,
    (variables: never, query: string) => Reply | Promise<Reply>
  >,
  credential: DeviceCredential | null = {
    deviceId: DEVICE,
    tenantId: TENANT,
    deviceSecret: 'secreto',
  },
) {
  const { db } = openTestDatabase();
  const store = new MemoryStore(credential);
  const server = fakeServer(handlers);
  const timer = manualSchedule();
  const runner = new SyncRunner({
    db,
    store,
    endpoint: { url: 'http://servidor/api/graphql', fetch: server.fetch },
    platform: 'windows',
    appVersion: '0.1.0',
    now: () => clockNow,
    // A la mitad: las esperas largas quedan exactas (sin el ±20 %).
    random: () => random,
    schedule: timer.schedule,
  });
  return { db, store, server, timer, runner };
}

describe('SyncRunner', () => {
  it('emparejada y con red: envía el outbox y queda sin problemas', async () => {
    const { db, runner, server, timer } = setup(ONLINE);
    await sell(db, 3);
    expect(await runner.status()).toMatchObject({
      pending: 3,
      problem: null,
      enrolled: false,
      ready: false,
    });
    runner.start();
    expect(timer.last().ms).toBe(0);
    await runner.runNow();
    expect(server.calls).toEqual([
      'SyncServerInfo',
      'DeviceToken',
      'SyncPush',
      'SyncPull',
    ]);
    expect(await runner.status()).toEqual({
      paired: true,
      enrolled: true,
      ready: true,
      terminalId: DEVICE,
      pending: 0,
      needsReview: 0,
      lastSyncAt: NOW.toISOString(),
      online: true,
      problem: null,
    });
    // El siguiente ciclo, en 15 s.
    expect(timer.last().ms).toBe(15_000);
    runner.stop();
    expect(timer.last().cancelled).toBe(true);
  });

  it('sin emparejar solo mide el reloj (la venta lo exige) y pide emparejar', async () => {
    const { db, runner, server } = setup(ONLINE, null);
    await sell(db, 1);
    await runner.runNow();
    // Ni token ni envío: el latido es público (docs/arquitectura.md §5).
    expect(server.calls).toEqual(['SyncServerInfo']);
    const [clock] = await db.transaction((tx) =>
      tx.query<{ clock_skew_ms: number | null }>(
        'SELECT clock_skew_ms FROM sync_state WHERE id = 1',
        [],
      ),
    );
    expect(clock?.clock_skew_ms).toBe(0);
    expect(await runner.status()).toMatchObject({
      paired: false,
      terminalId: null,
      pending: 1,
      online: true,
      problem: 'not-paired',
    });
  });

  it('sin emparejar y sin red sigue pidiendo emparejar', async () => {
    const { runner } = setup(
      { SyncServerInfo: () => new TypeError('fetch failed') },
      null,
    );
    await runner.runNow();
    expect(await runner.status()).toMatchObject({
      online: false,
      problem: 'not-paired',
    });
  });

  it('sin red: los eventos esperan y el estado dice offline', async () => {
    const { db, runner } = setup({
      SyncServerInfo: () => new TypeError('fetch failed'),
    });
    await sell(db, 2);
    await runner.runNow();
    expect(await runner.status()).toMatchObject({
      pending: 2,
      online: false,
      problem: 'offline',
    });
  });

  it('si el servidor rechaza el secreto, aparta la credencial, pide emparejar de nuevo y sigue midiendo el reloj', async () => {
    const { db, runner, store, timer } = setup({
      ...ONLINE,
      DeviceToken: () => gqlError('DEVICE_AUTH_FAILED'),
    });
    await sell(db, 2);
    runner.start();
    await runner.runNow();
    expect(store.value).toBeNull();
    expect(store.rejectedValue?.deviceSecret).toBe('secreto');
    expect(await runner.status()).toMatchObject({
      paired: false,
      pending: 2,
      problem: 'pairing-required',
    });
    // Sin credencial el ciclo solo mide el reloj: va al ritmo normal.
    expect(timer.last().ms).toBe(15_000);
    runner.stop();
  });

  /** Servidor que se puede «revocar» y «corregir»; la caja ya enrolada. */
  async function enrolledThenRevoked() {
    let revoked = false;
    const ctx = setup({
      ...ONLINE,
      DeviceToken: () =>
        revoked ? gqlError('DEVICE_AUTH_FAILED') : ONLINE.DeviceToken(),
      SyncPush: (variables: never) =>
        revoked ? gqlError('UNAUTHENTICATED') : ONLINE.SyncPush(variables),
    });
    await ctx.runner.runNow();
    expect((await ctx.runner.status()).enrolled).toBe(true);
    revoked = true;
    await sell(ctx.db, 2);
    await ctx.runner.runNow();
    expect(ctx.store.rejectedValue).not.toBeNull();
    const tokenCalls = () =>
      ctx.server.calls.filter((c) => c === 'DeviceToken').length;
    return {
      ...ctx,
      tokenCalls,
      fix: () => {
        revoked = false;
      },
    };
  }

  it('prueba la credencial rechazada a los 5 min; si el servidor la acepta, vuelve sola y vacía el outbox', async () => {
    const { runner, store, tokenCalls, fix } = await enrolledThenRevoked();
    const afterReject = tokenCalls();

    // El backend se corrige; antes de 5 min la caja no vuelve a probar.
    fix();
    advance(4 * 60_000);
    await runner.runNow();
    expect(tokenCalls()).toBe(afterReject);
    expect((await runner.status()).problem).toBe('pairing-required');

    advance(60_000);
    await runner.runNow();
    expect(tokenCalls()).toBe(afterReject + 1);
    expect(store.value?.deviceSecret).toBe('secreto');
    expect(store.rejectedValue).toBeNull();
    expect(await runner.status()).toMatchObject({
      paired: true,
      pending: 0,
      problem: null,
    });
  });

  it('cada 5 min durante la primera hora y luego cada 30 min, sin límite', async () => {
    const { runner, tokenCalls } = await enrolledThenRevoked();
    const base = tokenCalls();
    // Minutos 5, 10, …, 60: doce intentos.
    for (let i = 0; i < 12; i++) {
      advance(5 * 60_000);
      await runner.runNow();
    }
    expect(tokenCalls()).toBe(base + 12);
    // Desde la hora, cada 30 min: el siguiente al minuto 90.
    advance(29 * 60_000);
    await runner.runNow();
    expect(tokenCalls()).toBe(base + 12);
    advance(60_000);
    await runner.runNow();
    expect(tokenCalls()).toBe(base + 13);
    advance(30 * 60_000);
    await runner.runNow();
    expect(tokenCalls()).toBe(base + 14);
  });

  /** Como `enrolledThenRevoked`, pero el almacén no puede apartar la negada. */
  async function enrolledThenRevokedLocked() {
    let revoked = false;
    let locked = true;
    const ctx = setup({
      ...ONLINE,
      DeviceToken: () =>
        revoked ? gqlError('DEVICE_AUTH_FAILED') : ONLINE.DeviceToken(),
      SyncPush: (variables: never) =>
        revoked ? gqlError('UNAUTHENTICATED') : ONLINE.SyncPush(variables),
    });
    const reject = ctx.store.reject.bind(ctx.store);
    ctx.store.reject = async (secret: string) => {
      if (locked) throw new Error('EBUSY');
      return reject(secret);
    };
    await ctx.runner.runNow();
    revoked = true;
    await sell(ctx.db, 2);
    await ctx.runner.runNow();
    expect(ctx.store.rejectedValue).toBeNull();
    return {
      ...ctx,
      tokenCalls: () =>
        ctx.server.calls.filter((c) => c === 'DeviceToken').length,
      fix: () => {
        revoked = false;
      },
      unlock: () => {
        locked = false;
      },
    };
  }

  it('si no puede apartar la negada (archivo bloqueado), no pide token en cada ciclo; la prueba con el calendario de la rechazada', async () => {
    const { runner, store, server, tokenCalls, fix } =
      await enrolledThenRevokedLocked();
    // La negada sigue en el espacio activo, pero la interfaz pide emparejar.
    expect(store.value?.deviceSecret).toBe('secreto');
    expect(await runner.status()).toMatchObject({
      paired: false,
      problem: 'pairing-required',
    });
    const afterReject = tokenCalls();
    // Diez ciclos de 15 s: solo el reloj, ningún token.
    for (let i = 0; i < 10; i++) {
      advance(15_000);
      await runner.runNow();
    }
    expect(tokenCalls()).toBe(afterReject);
    expect(server.calls.slice(-1)).toEqual(['SyncServerInfo']);

    // A los 5 min la prueba de nuevo; el backend ya se corrigió.
    fix();
    advance(5 * 60_000);
    await runner.runNow();
    expect(tokenCalls()).toBe(afterReject + 1);
    expect(await runner.status()).toMatchObject({
      paired: true,
      pending: 0,
      problem: null,
    });
  });

  it('si el bloqueo del archivo pasa, aparta la negada en el ciclo siguiente sin ir a la red', async () => {
    const { runner, store, tokenCalls, unlock } =
      await enrolledThenRevokedLocked();
    const afterReject = tokenCalls();
    unlock();
    advance(15_000);
    await runner.runNow();
    expect(store.value).toBeNull();
    expect(store.rejectedValue?.deviceSecret).toBe('secreto');
    expect(tokenCalls()).toBe(afterReject);
  });

  it('negada sin apartar y el archivo ocupado: ni token ni apartarla hasta que se suelte', async () => {
    const { runner, store, tokenCalls, unlock } =
      await enrolledThenRevokedLocked();
    const afterReject = tokenCalls();
    unlock();
    store.busy = true;
    for (let i = 0; i < 3; i++) {
      advance(15_000);
      await runner.runNow();
    }
    expect(tokenCalls()).toBe(afterReject);
    expect(store.value?.deviceSecret).toBe('secreto');
    expect(store.rejectedValue).toBeNull();
    store.busy = false;
    advance(15_000);
    await runner.runNow();
    expect(store.value).toBeNull();
    expect(store.rejectedValue?.deviceSecret).toBe('secreto');
    expect(tokenCalls()).toBe(afterReject);
  });

  it('con la base marcada como vieja no prueba la rechazada', async () => {
    const { db, runner, store, tokenCalls, fix } = await enrolledThenRevoked();
    await db.transaction((tx) =>
      tx.execute(
        "UPDATE sync_state SET stale_since = '2026-12-11T15:00:00Z' WHERE id = 1",
        [],
      ),
    );
    fix();
    const before = tokenCalls();
    advance(5 * 60_000);
    await runner.runNow();
    expect(tokenCalls()).toBe(before);
    expect(store.value).toBeNull();
    expect((await runner.status()).problem).toBe('stale-local-data');
  });

  it('las esperas largas llevan ±20 % al azar', async () => {
    random = 0;
    const low = setup({
      ...ONLINE,
      SyncPush: () => gqlError('UNAUTHENTICATED'),
    });
    await sell(low.db, 1);
    low.runner.start();
    await low.runner.runNow();
    expect(low.timer.last().ms).toBe(4 * 60_000);
    low.runner.stop();

    random = 0.999;
    const ctx = await enrolledThenRevoked();
    const base = ctx.tokenCalls();
    // 5 min × 1,1996: a los 5 min todavía no toca; a los 6, sí.
    advance(5 * 60_000);
    await ctx.runner.runNow();
    expect(ctx.tokenCalls()).toBe(base);
    advance(60_000);
    await ctx.runner.runNow();
    expect(ctx.tokenCalls()).toBe(base + 1);
  });

  it('sin red no prueba la rechazada; al volver la red (o al arrancar) la prueba enseguida', async () => {
    let online = true;
    const handlers = {
      ...ONLINE,
      SyncServerInfo: () =>
        online ? ONLINE.SyncServerInfo() : new Error('ECONNREFUSED'),
    };
    const { runner, store, server } = setup(handlers);
    await runner.runNow();
    expect((await runner.status()).enrolled).toBe(true);
    // Apartada en una ejecución anterior; esta arranca sin credencial activa.
    await store.reject('secreto');
    online = false;
    const before = server.calls.length;
    await runner.runNow();
    expect(server.calls.slice(before)).toEqual(['SyncServerInfo']);
    online = true;
    await runner.runNow();
    expect(store.value?.deviceSecret).toBe('secreto');
    expect((await runner.status()).problem).toBeNull();
  });

  it('sin base enrolada no prueba la rechazada', async () => {
    const { runner, store, server } = setup(ONLINE, null);
    store.rejectedValue = {
      deviceId: DEVICE,
      tenantId: TENANT,
      deviceSecret: 'v',
    };
    await runner.runNow();
    expect(server.calls).toEqual(['SyncServerInfo']);
    expect(store.value).toBeNull();
  });

  it('una rechazada de otra terminal que la base local no se prueba', async () => {
    const { runner, store, server } = setup(ONLINE);
    await runner.runNow();
    expect((await runner.status()).enrolled).toBe(true);
    await store.reject('secreto');
    store.rejectedValue = {
      deviceId: '0193a5c2-0000-7000-8000-000000000099',
      tenantId: TENANT,
      deviceSecret: 'otra',
    };
    const before = server.calls.length;
    advance(5 * 60_000);
    await runner.runNow();
    expect(server.calls.slice(before)).toEqual(['SyncServerInfo']);
    expect(store.value).toBeNull();
  });

  it('otro rechazo de identidad: reintenta en 5 min sin borrar la credencial', async () => {
    const { db, runner, store, timer } = setup({
      ...ONLINE,
      SyncPush: () => gqlError('UNAUTHENTICATED'),
    });
    await sell(db, 1);
    runner.start();
    await runner.runNow();
    expect(store.value).not.toBeNull();
    expect(await runner.status()).toMatchObject({ problem: 'auth' });
    expect(timer.last().ms).toBe(5 * 60_000);
    runner.stop();
  });

  it('revocada con el token vigente: el sync la rechaza, pide otro token, se lo niegan y pide emparejar', async () => {
    let tokens = 0;
    const { db, runner, store, server } = setup({
      ...ONLINE,
      DeviceToken: () =>
        ++tokens === 1 ? ONLINE.DeviceToken() : gqlError('DEVICE_AUTH_FAILED'),
      SyncPush: () => gqlError('UNAUTHENTICATED'),
    });
    await sell(db, 2);
    await runner.runNow();
    expect(server.calls).toEqual([
      'SyncServerInfo',
      'DeviceToken',
      'SyncPush',
      'DeviceToken',
    ]);
    expect(store.value).toBeNull();
    expect(store.rejectedValue).not.toBeNull();
    // Las ventas no se pierden: esperan a que la emparejen de nuevo.
    expect(await runner.status()).toMatchObject({
      pending: 2,
      problem: 'pairing-required',
    });
  });

  it('enrolada y sin credencial tras reiniciar: sigue pidiendo emparejar de nuevo, no como caja nueva', async () => {
    const { db, runner, store, timer } = setup(ONLINE);
    await runner.runNow();
    expect((await runner.status()).enrolled).toBe(true);
    // Revocada: DeviceSession apartó la credencial; luego la caja se reinicia.
    await store.reject('secreto');
    const restarted = new SyncRunner({
      db,
      store,
      endpoint: {
        url: 'http://servidor/api/graphql',
        fetch: fakeServer(ONLINE).fetch,
      },
      platform: 'windows',
      appVersion: '0.1.0',
      now: () => NOW,
      schedule: timer.schedule,
    });
    expect(await restarted.status()).toMatchObject({
      paired: false,
      enrolled: true,
      problem: 'pairing-required',
    });
  });

  it('credencial ilegible: aviso propio, no marca la caja sin red, sigue vendiendo; emparejar de nuevo la arregla', async () => {
    const { db, runner, server, store } = setup({
      ...ONLINE,
      PairDevice: () => ({
        body: {
          data: {
            pairDevice: {
              deviceId: DEVICE,
              tenantId: TENANT,
              deviceSecret: 'nuevo',
            },
          },
        },
      }),
    });
    // Ya enrolada: tiene su base local.
    await runner.runNow();
    store.value = null;
    store.unreadable = true;
    // Una rechazada vieja no reemplaza a la ilegible.
    store.rejectedValue = {
      deviceId: DEVICE,
      tenantId: TENANT,
      deviceSecret: 'vieja',
    };
    server.calls.length = 0;
    await sell(db, 2);

    await runner.runNow();
    // Solo el reloj: ni token ni envío, y no se prueba la rechazada.
    expect(server.calls).toEqual(['SyncServerInfo']);
    expect(await runner.status()).toMatchObject({
      paired: false,
      enrolled: true,
      pending: 2,
      online: true,
      problem: 'credential-unreadable',
    });

    await expect(runner.pair('K7QM-3XPD')).resolves.toEqual({
      ok: true,
      terminalId: DEVICE,
    });
    await runner.runNow();
    expect(await runner.status()).toMatchObject({
      paired: true,
      pending: 0,
      problem: null,
    });
  });

  it('credencial ilegible por un momento (archivo ocupado): reintenta en el ciclo normal y se recupera sola', async () => {
    const { db, runner, server, store, timer } = setup(ONLINE);
    await sell(db, 1);
    // Fallan la segunda lectura del ciclo (la del token) y la del estado.
    const load = store.load.bind(store);
    let reads = 0;
    store.load = async () => {
      reads++;
      if (reads === 2 || reads === 3) {
        throw new CredentialBusyError('archivo ocupado');
      }
      return load();
    };
    runner.start();
    await runner.runNow();
    expect(server.calls).not.toContain('SyncPush');
    // Sin la espera de 5 min de los rechazos de identidad.
    expect(timer.last().ms).toBe(15_000);
    // Pasajero: no pide soporte.
    expect(await runner.status()).toMatchObject({
      problem: 'credential-busy',
    });

    await runner.runNow();
    expect(await runner.status()).toMatchObject({
      paired: true,
      pending: 0,
      problem: null,
    });
    runner.stop();
  });

  it('archivo de la credencial ocupado: avisa que se reintentará y, tras unos minutos, que revise el antivirus; nunca ofrece emparejar', async () => {
    const { db, runner, server, store } = setup(ONLINE);
    await sell(db, 1);
    await runner.runNow();
    store.busy = true;
    // Antes del primer ciclo con el archivo ocupado, el estado ya lo ve.
    expect(await runner.status()).toMatchObject({ problem: 'credential-busy' });
    // Ciclos de 15 s hasta justo antes del límite: sigue «se reintentará».
    await runner.runNow();
    for (let t = 15_000; t < BUSY_NOTICE_AFTER_MS; t += 15_000) {
      advance(15_000);
      await runner.runNow();
      expect(await runner.status()).toMatchObject({
        problem: 'credential-busy',
      });
    }
    server.calls.length = 0;
    advance(15_000);
    await runner.runNow();
    // Sigue el latido, sin token ni rechazada.
    expect(server.calls).toEqual(['SyncServerInfo']);
    // Nunca `credential-unreadable`: emparejar no arregla un archivo ocupado.
    expect(await runner.status()).toMatchObject({
      problem: 'credential-blocked',
    });

    // Al soltarse el archivo vuelve sola, sin emparejar.
    store.busy = false;
    await sell(db, 2);
    await runner.runNow();
    expect(await runner.status()).toMatchObject({
      paired: true,
      pending: 0,
      problem: null,
    });
    // La cuenta vuelve a empezar.
    store.busy = true;
    await runner.runNow();
    expect(await runner.status()).toMatchObject({ problem: 'credential-busy' });
  });

  it('archivo ocupado con una rechazada guardada: no la prueba ni la restaura', async () => {
    const { runner, server, store } = setup(ONLINE);
    await runner.runNow();
    const active = store.value;
    store.rejectedValue = {
      deviceId: DEVICE,
      tenantId: TENANT,
      deviceSecret: 'vieja',
    };
    store.busy = true;
    server.calls.length = 0;
    await runner.runNow();
    advance(BUSY_NOTICE_AFTER_MS);
    await runner.runNow();
    expect(await runner.status()).toMatchObject({
      problem: 'credential-blocked',
    });
    expect(server.calls.every((c) => c === 'SyncServerInfo')).toBe(true);
    expect(store.value).toEqual(active);
    expect(store.rejectedValue?.deviceSecret).toBe('vieja');
  });

  it('si la credencial ya se lee, el estado no repite el aviso de ilegible del último ciclo', async () => {
    const { runner, store } = setup(ONLINE);
    await runner.runNow();
    store.busy = true;
    await runner.runNow();
    advance(BUSY_NOTICE_AFTER_MS);
    await runner.runNow();
    expect(await runner.status()).toMatchObject({
      problem: 'credential-blocked',
    });
    store.busy = false;
    expect(await runner.status()).toMatchObject({
      paired: true,
      problem: null,
    });
  });

  it('un ciclo que lee la credencial reinicia la medida del tiempo ocupado', async () => {
    const { runner, store } = setup(ONLINE);
    await runner.runNow();
    store.busy = true;
    await runner.runNow();
    advance(BUSY_NOTICE_AFTER_MS - 15_000);
    store.busy = false;
    await runner.runNow();
    store.busy = true;
    advance(15_000);
    await runner.runNow();
    expect(await runner.status()).toMatchObject({ problem: 'credential-busy' });
  });

  it('comercio suspendido: avisa, conserva credencial y token, y al reactivar vacía el outbox', async () => {
    let suspended = true;
    const { db, runner, store, timer, server } = setup({
      ...ONLINE,
      SyncPush: (variables: never) =>
        suspended ? gqlError('TENANT_SUSPENDED') : ONLINE.SyncPush(variables),
    });
    await sell(db, 2);
    runner.start();
    await runner.runNow();
    expect(store.value).not.toBeNull();
    expect(await runner.status()).toMatchObject({
      paired: true,
      pending: 2,
      online: true,
      problem: 'suspended',
    });
    expect(timer.last().ms).toBe(5 * 60_000);
    suspended = false;
    await runner.runNow();
    expect(await runner.status()).toMatchObject({ pending: 0, problem: null });
    // Un solo token en todo el proceso: la suspensión no lo invalida.
    expect(server.calls.filter((c) => c === 'DeviceToken')).toHaveLength(1);
    runner.stop();
  });

  it('el servidor ya recibió más de lo que tiene esta base: copia vieja, «stale-local-data» y sigue enviando', async () => {
    const withSeq = (reply: Reply, field: string, seq: string): Reply => {
      if (reply instanceof Error) return reply;
      const body = reply.body as { data: Record<string, object> };
      return {
        ...reply,
        body: {
          data: { [field]: { ...body.data[field], lastReceivedSeq: seq } },
        },
      };
    };
    const { db, runner, server } = setup({
      ...ONLINE,
      SyncPush: (variables: never) =>
        withSeq(ONLINE.SyncPush(variables), 'syncPush', '40'),
      SyncPull: (variables: never) =>
        withSeq(ONLINE.SyncPull(variables), 'syncPull', '40'),
    });
    await sell(db, 2);
    await runner.runNow();
    // Lo vendido se envió igual: el servidor manda lo repetido a revisión.
    expect(server.calls).toContain('SyncPush');
    expect(await runner.status()).toMatchObject({
      pending: 0,
      paired: true,
      problem: 'stale-local-data',
    });
  });

  it('backend que no anuncia lastReceivedSeq: no lo pide y sigue sincronizando', async () => {
    // Un backend sin ese campo rechaza la consulta entera si lo trae
    // (GRAPHQL_VALIDATION_FAILED). Sí conoce `capabilities`: ver el límite en
    // docs/arquitectura.md §2, «Capacidades del servidor».
    const strict =
      (handler: (variables: never) => Reply) =>
      (variables: never, query: string): Reply =>
        query.includes('lastReceivedSeq')
          ? {
              status: 400,
              body: {
                errors: [
                  {
                    message: 'Cannot query field "lastReceivedSeq"',
                    extensions: { code: 'GRAPHQL_VALIDATION_FAILED' },
                  },
                ],
              },
            }
          : handler(variables);
    const { db, runner, server } = setup({
      ...ONLINE,
      SyncServerInfo: () => ({
        body: {
          data: {
            syncServerInfo: {
              serverTime: clockNow.toISOString(),
              serverProtocolMin: 1,
            },
          },
        },
      }),
      SyncPush: strict(ONLINE.SyncPush),
      SyncPull: strict(ONLINE.SyncPull),
    });
    await sell(db, 2);
    await runner.runNow();
    expect(server.calls).toEqual(
      expect.arrayContaining(['SyncPush', 'SyncPull']),
    );
    expect(await runner.status()).toMatchObject({
      pending: 0,
      paired: true,
      problem: null,
    });
    runner.stop();
  });

  it('LOCAL_SEQ_REUSED sobre un evento propio: copia que vendió más allá del hueco, queda marcada', async () => {
    const { db, runner } = setup({
      ...ONLINE,
      SyncPush: (variables: {
        input: { events: { eventId: string }[] };
      }): Reply => ({
        body: {
          data: {
            syncPush: {
              serverTime: clockNow.toISOString(),
              serverProtocolMin: 1,
              results: variables.input.events.map((e) => ({
                eventId: e.eventId,
                status: 'CONFLICT',
                error: 'LOCAL_SEQ_REUSED',
              })),
            },
          },
        },
      }),
    });
    await sell(db, 1);
    await runner.runNow();
    expect((await runner.status()).problem).toBe('stale-local-data');
  });

  describe('desbloqueo por soporte (clear-stale-base)', () => {
    /**
     * Servidor que responde LOCAL_SEQ_REUSED mientras `reused` y, si hay
     * `clearedAt`, lo devuelve con `lastReceivedSeq` en push y pull.
     */
    function staleServer() {
      const state: {
        reused: boolean;
        clearedAt: string | null;
        /** Lo que ve el push si su caché del gate va atrás del pull. */
        pushClearedAt?: string | null;
        received: string;
        sentAfterClear: string[];
      } = { reused: true, clearedAt: null, received: '1', sentAfterClear: [] };
      const extra = (push = false) => ({
        lastReceivedSeq: state.received,
        staleClearedAt:
          push && state.pushClearedAt !== undefined
            ? state.pushClearedAt
            : state.clearedAt,
      });
      const ctx = setup({
        ...ONLINE,
        SyncPush: (variables: {
          input: { events: { eventId: string }[] };
        }): Reply => {
          if (!state.reused) {
            state.sentAfterClear.push(
              ...variables.input.events.map((e) => e.eventId),
            );
          }
          return {
            body: {
              data: {
                syncPush: {
                  serverTime: clockNow.toISOString(),
                  serverProtocolMin: 1,
                  results: variables.input.events.map((e) =>
                    state.reused
                      ? {
                          eventId: e.eventId,
                          status: 'CONFLICT',
                          error: 'LOCAL_SEQ_REUSED',
                        }
                      : { eventId: e.eventId, status: 'APPLIED', error: null },
                  ),
                  ...extra(true),
                },
              },
            },
          };
        },
        SyncPull: (variables: never) => {
          const reply = ONLINE.SyncPull(variables);
          if (reply instanceof Error) return reply;
          const body = reply.body as { data: { syncPull: object } };
          return {
            body: { data: { syncPull: { ...body.data.syncPull, ...extra() } } },
          };
        },
      });
      return { ...ctx, state };
    }

    it('desbloqueo posterior a la marca: vuelve a vender y reenvía lo que estaba en revisión', async () => {
      const { db, runner, state } = staleServer();
      await sell(db, 1);
      await runner.runNow();
      expect(await runner.status()).toMatchObject({
        problem: 'stale-local-data',
        needsReview: 1,
      });
      // Soporte revisa: era el mismo evento (falso positivo) y desbloquea.
      advance(60_000);
      state.reused = false;
      state.clearedAt = clockNow.toISOString();
      advance(1_000);
      await runner.runNow();
      await runner.runNow();
      expect(await runner.status()).toMatchObject({
        problem: null,
        pending: 0,
        needsReview: 0,
      });
      expect(state.sentAfterClear).toHaveLength(1);
    });

    it('si el reenvío vuelve a chocar, la caja se marca de nuevo', async () => {
      const { db, runner, state } = staleServer();
      await sell(db, 1);
      await runner.runNow();
      advance(60_000);
      // Desbloqueada, pero sí era otro evento: el servidor sigue en conflicto.
      state.clearedAt = clockNow.toISOString();
      advance(1_000);
      await runner.runNow();
      // Reencolada pero sin respuesta del servidor: sigue sin vender.
      expect(await runner.status()).toMatchObject({
        problem: 'stale-local-data',
        needsReview: 0,
      });
      advance(15_000);
      await runner.runNow();
      expect(await runner.status()).toMatchObject({
        problem: 'stale-local-data',
        needsReview: 1,
      });
      // Y ya no se reencola: la detección es posterior al desbloqueo.
      advance(15_000);
      await runner.runNow();
      expect((await runner.status()).needsReview).toBe(1);
    });

    it('una detección nueva en el push no la borra el desbloqueo que trae el pull del mismo ciclo', async () => {
      const { db, runner, state } = staleServer();
      await sell(db, 1);
      await runner.runNow();
      advance(60_000);
      // Soporte desbloquea; el push del ciclo aún ve el caché viejo del
      // servidor y trae otro LOCAL_SEQ_REUSED, el pull ya ve el desbloqueo.
      state.clearedAt = clockNow.toISOString();
      state.pushClearedAt = null;
      advance(1_000);
      // Dos ventas nuevas: tres eventos en revisión.
      await sell(db, 2);
      await runner.runNow();
      expect(await runner.status()).toMatchObject({
        problem: 'stale-local-data',
        needsReview: 3,
      });
    });

    it('un push que trae el desbloqueo y un LOCAL_SEQ_REUSED nuevo queda marcado', async () => {
      const { db, runner, state } = staleServer();
      await sell(db, 1);
      await runner.runNow();
      advance(60_000);
      state.clearedAt = clockNow.toISOString();
      advance(1_000);
      await sell(db, 2);
      await runner.runNow();
      expect((await runner.status()).problem).toBe('stale-local-data');
    });

    it('un desbloqueo anterior a la marca, o con la base atrás, no la borra', async () => {
      const { db, runner, state } = staleServer();
      state.clearedAt = new Date(clockNow.getTime() - 1_000).toISOString();
      await sell(db, 1);
      await runner.runNow();
      state.reused = false;
      advance(60_000);
      await runner.runNow();
      expect((await runner.status()).problem).toBe('stale-local-data');

      // Desbloqueo nuevo, pero el servidor recibió más de lo que tiene la base.
      state.clearedAt = clockNow.toISOString();
      state.received = '40';
      advance(1_000);
      await runner.runNow();
      expect((await runner.status()).problem).toBe('stale-local-data');
    });
  });

  it('otro conflicto (no LOCAL_SEQ_REUSED) solo aparta el evento para revisión', async () => {
    const { db, runner } = setup({
      ...ONLINE,
      SyncPush: (variables: {
        input: { events: { eventId: string }[] };
      }): Reply => ({
        body: {
          data: {
            syncPush: {
              serverTime: clockNow.toISOString(),
              serverProtocolMin: 1,
              results: variables.input.events.map((e) => ({
                eventId: e.eventId,
                status: 'CONFLICT',
                error: 'EVENT_FROM_OTHER_TERMINAL',
              })),
            },
          },
        },
      }),
    });
    await sell(db, 1);
    await runner.runNow();
    expect(await runner.status()).toMatchObject({
      problem: null,
      needsReview: 1,
    });
  });

  it('caja al día: lastReceivedSeq igual a su último local_seq no la marca', async () => {
    const { db, runner } = setup({
      ...ONLINE,
      SyncPull: (variables: never) => {
        const reply = ONLINE.SyncPull(variables);
        if (reply instanceof Error) return reply;
        const body = reply.body as { data: { syncPull: object } };
        return {
          body: {
            data: { syncPull: { ...body.data.syncPull, lastReceivedSeq: '2' } },
          },
        };
      },
    });
    await sell(db, 2);
    await runner.runNow();
    expect((await runner.status()).problem).toBeNull();
  });

  it('pair valida la forma, empareja y dispara un ciclo enseguida', async () => {
    const { runner, store, timer } = setup(
      {
        ...ONLINE,
        PairDevice: (variables: { input: { code: string } }) => {
          expect(variables.input.code).toBe('K7QM-3XPD');
          return {
            body: {
              data: {
                pairDevice: {
                  deviceId: DEVICE,
                  tenantId: TENANT,
                  deviceSecret: 's',
                },
              },
            },
          };
        },
      },
      null,
    );
    // Una rechazada anterior se descarta al emparejar de nuevo.
    store.rejectedValue = {
      deviceId: DEVICE,
      tenantId: TENANT,
      deviceSecret: 'v',
    };
    runner.start();
    await expect(runner.pair('no')).resolves.toEqual({
      ok: false,
      failure: 'INVALID_FORMAT',
    });
    await expect(runner.pair(' k7qm 3xpd ')).resolves.toEqual({
      ok: true,
      terminalId: DEVICE,
    });
    expect(store.value?.deviceId).toBe(DEVICE);
    expect(store.rejectedValue).toBeNull();
    expect(timer.last().ms).toBe(0);
    runner.stop();
  });

  it('pair traduce los fallos sin detalles', async () => {
    const invalid = setup(
      { PairDevice: () => gqlError('PAIRING_CODE_INVALID') },
      null,
    );
    await expect(invalid.runner.pair('K7QM-3XPD')).resolves.toEqual({
      ok: false,
      failure: 'INVALID_CODE',
    });
    const stale = setup(
      { PairDevice: () => gqlError('LOCAL_DATA_STALE') },
      null,
    );
    await expect(stale.runner.pair('K7QM-3XPD')).resolves.toEqual({
      ok: false,
      failure: 'STALE_LOCAL_DATA',
    });
    const offline = setup(
      { PairDevice: () => new TypeError('fetch failed') },
      null,
    );
    await expect(offline.runner.pair('K7QM-3XPD')).resolves.toEqual({
      ok: false,
      failure: 'OFFLINE',
    });
    const broken = setup(
      { PairDevice: () => ({ status: 500, body: {} }) },
      null,
    );
    await expect(broken.runner.pair('K7QM-3XPD')).resolves.toEqual({
      ok: false,
      failure: 'SERVER',
    });
  });
});

describe('SyncRunner y syncPull', () => {
  it('stop espera el ciclo en curso antes de dejar cerrar la base', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    // El latido queda esperando hasta que se libere la compuerta.
    const { runner } = setup({
      ...ONLINE,
      SyncServerInfo: async () => {
        await gate;
        return new TypeError('fetch failed');
      },
    });
    runner.start();
    const cycle = runner.runNow();
    let stopped = false;
    const stopping = runner.stop().then(() => (stopped = true));
    await Promise.resolve();
    expect(stopped).toBe(false);
    release();
    await cycle;
    await stopping;
    expect(stopped).toBe(true);
  });

  it('la primera sincronización enrola la caja; las siguientes siguen desde su versión', async () => {
    const { runner, server } = setup(ONLINE);
    expect((await runner.status()).enrolled).toBe(false);
    await runner.runNow();
    expect((await runner.status()).enrolled).toBe(true);
    await runner.runNow();
    expect(server.calls.filter((c) => c === 'SyncPull')).toHaveLength(2);
  });

  it('si el pull pierde la red, queda offline y reintenta en el ciclo normal', async () => {
    const { runner, timer } = setup({
      ...ONLINE,
      SyncPull: () => new TypeError('fetch failed'),
    });
    runner.start();
    await runner.runNow();
    expect((await runner.status()).problem).toBe('offline');
    expect(timer.last().ms).toBe(15_000);
  });

  it('si el pull es rechazado por identidad, espera como el push', async () => {
    const { runner, timer } = setup({
      ...ONLINE,
      SyncPull: () => gqlError('UNAUTHENTICATED'),
    });
    runner.start();
    await runner.runNow();
    expect((await runner.status()).problem).toBe('auth');
    expect(timer.last().ms).toBe(5 * 60_000);
  });

  it('sin push exitoso no hace pull', async () => {
    const { db, runner, server } = setup({
      ...ONLINE,
      SyncPush: () => new TypeError('fetch failed'),
    });
    await sell(db, 1);
    await runner.runNow();
    expect(server.calls).not.toContain('SyncPull');
  });
});

describe('SyncRunner: un solo temporizador', () => {
  /** El latido espera la compuerta: deja un ciclo en curso a voluntad. */
  function gatedSetup(credential?: DeviceCredential | null) {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    let gated = true;
    const ctx = setup(
      {
        ...ONLINE,
        SyncServerInfo: async () => {
          if (gated) {
            gated = false;
            await gate;
          }
          return ONLINE.SyncServerInfo();
        },
        PairDevice: () => ({
          body: {
            data: {
              pairDevice: {
                deviceId: DEVICE,
                tenantId: TENANT,
                deviceSecret: 's',
              },
            },
          },
        }),
      },
      credential,
    );
    return { ...ctx, release };
  }

  it('un ciclo pedido a mano reemplaza al pendiente: no quedan dos cadenas', async () => {
    const { runner, timer } = setup(ONLINE);
    runner.start();
    await runner.runNow();
    expect(timer.pending()).toHaveLength(1);
    expect(timer.last().ms).toBe(15_000);
    await runner.runNow();
    expect(timer.pending()).toHaveLength(1);
    await runner.stop();
    expect(timer.pending()).toHaveLength(0);
  });

  it('emparejar durante un ciclo: el siguiente sale apenas termine, y solo uno', async () => {
    const { runner, timer, server, release } = gatedSetup(null);
    runner.start();
    const cycle = runner.runNow();
    await expect(runner.pair('K7QM-3XPD')).resolves.toMatchObject({
      ok: true,
    });
    release();
    await cycle;
    // El ciclo en curso leyó la caja sin credencial: hace falta otro ya.
    expect(timer.pending()).toHaveLength(1);
    expect(timer.last().ms).toBe(0);
    timer.last().run();
    await runner.runNow();
    expect(server.calls).toContain('SyncPull');
    expect(timer.pending()).toHaveLength(1);
    expect(timer.last().ms).toBe(15_000);
    await runner.stop();
  });

  it('arrancar de nuevo mientras termina el ciclo de un stop deja una sola cadena', async () => {
    const { runner, timer, release } = gatedSetup();
    runner.start();
    const cycle = runner.runNow();
    const stopping = runner.stop();
    runner.start();
    release();
    await cycle;
    await stopping;
    expect(timer.pending()).toHaveLength(1);
    expect(timer.last().ms).toBe(0);
    await runner.stop();
    expect(timer.pending()).toHaveLength(0);
  });
});

describe('normalizePairingInput', () => {
  it('acepta el código con o sin guion y espacios, en minúsculas', () => {
    expect(normalizePairingInput('K7QM-3XPD')).toBe('K7QM-3XPD');
    expect(normalizePairingInput('k7qm3xpd')).toBe('K7QM-3XPD');
    expect(normalizePairingInput(' k7qm 3xpd ')).toBe('K7QM-3XPD');
  });

  it('rechaza lo que no tiene la forma', () => {
    for (const bad of [
      '',
      'K7QM-3XP',
      'K7QM-3XPD9',
      'K7QM_3XPD',
      12345678,
      null,
    ]) {
      expect(normalizePairingInput(bad)).toBeNull();
    }
    expect(normalizePairingInput('A'.repeat(40))).toBeNull();
  });
});
