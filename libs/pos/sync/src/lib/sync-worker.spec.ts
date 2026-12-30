// Worker de sync contra SQLite real (adaptador de referencia) y un transporte
// simulado. El servidor real se prueba en libs/backend/feature-sync y el
// recorrido completo en la simulación de la fase 3.
import type { DatabaseSync } from 'node:sqlite';
import {
  CASH_MOVEMENT_RECORDED,
  DRAWER_OPENED,
  SHIFT_CLOSED,
  SHIFT_OPENED,
  type SyncEventResult,
  type SyncPushRequest,
  type SyncPushResponse,
} from '@mt-pos/shared-contracts';
import { newId } from '@mt-pos/shared-domain';
import { openTestDatabase } from '../testing/test-database';
import { appendToOutbox } from './outbox';
import {
  SyncTransportError,
  createGraphqlSyncTransport,
  type FetchLike,
  type SyncTransport,
} from './sync-transport';
import { SyncWorker } from './sync-worker';

const TERMINAL = '0193a3e0-0000-7000-8000-000000000001';
let clock = Date.parse('2026-12-01T15:00:00.000Z');
const ctx = {
  terminalId: TERMINAL,
  appVersion: 'test',
  now: () => new Date(clock),
};

async function writeEvents(
  db: ReturnType<typeof openTestDatabase>['db'],
  n: number,
): Promise<string[]> {
  return db.transaction(async (tx) => {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const draft = await appendToOutbox(
        tx,
        { terminalId: TERMINAL, now: ctx.now },
        {
          eventType: 'SaleCompleted',
          aggregateType: 'Sale',
          aggregateId: newId(),
          payload: { n: i },
        },
      );
      ids.push(draft.eventId);
    }
    return ids;
  });
}

function outbox(raw: DatabaseSync) {
  return raw
    .prepare(
      'SELECT event_id, status, attempts, last_error FROM outbox ORDER BY local_seq',
    )
    .all() as {
    event_id: string;
    status: string;
    attempts: number;
    last_error: string | null;
  }[];
}

/** Servidor simulado: responde con la función dada y guarda lo recibido. */
function fakeServer(
  decide: (eventId: string, index: number) => SyncEventResult['status'],
  serverTime = () => new Date(clock).toISOString(),
) {
  const received: SyncPushRequest[] = [];
  const transport: SyncTransport = {
    serverInfo: async () => ({
      serverTime: serverTime(),
      serverProtocolMin: 1,
    }),
    async push(request): Promise<SyncPushResponse> {
      received.push(request);
      return {
        serverTime: serverTime(),
        serverProtocolMin: 1,
        results: request.events.map((e, i) => {
          const status = decide(e.eventId, i);
          return status === 'APPLIED'
            ? { eventId: e.eventId, status }
            : { eventId: e.eventId, status, error: 'TECHNICAL_ERROR' as const };
        }),
      };
    },
  };
  return { transport, received };
}

describe('SyncWorker', () => {
  it('envía el outbox en orden, con localSeq, y marca APPLIED', async () => {
    const { db, raw } = openTestDatabase();
    const ids = await writeEvents(db, 3);
    const server = fakeServer(() => 'APPLIED');
    const worker = new SyncWorker(db, server.transport, ctx);

    expect(await worker.pushOnce()).toMatchObject({ sent: 3, applied: 3 });
    const [request] = server.received;
    expect(request.events.map((e) => e.eventId)).toEqual(ids);
    expect(request.events.map((e) => e.localSeq)).toEqual([1, 2, 3]);
    expect(request).toMatchObject({ terminalId: TERMINAL, protocolVersion: 1 });
    expect(outbox(raw).map((r) => r.status)).toEqual([
      'APPLIED',
      'APPLIED',
      'APPLIED',
    ]);
    // Nada pendiente: el siguiente lote no envía nada.
    expect(await worker.pushOnce()).toMatchObject({ sent: 0 });
  });

  describe('eventos que el servidor no anunció (DrawerOpened)', () => {
    /** Venta, apertura del cajón y venta, en ese orden. */
    async function setup(batchSize = 100) {
      const { db, raw } = openTestDatabase();
      await writeEvents(db, 1);
      await db.transaction((tx) =>
        appendToOutbox(
          tx,
          { terminalId: TERMINAL, now: ctx.now },
          {
            eventType: DRAWER_OPENED,
            aggregateType: 'CashMovement',
            aggregateId: newId(),
            payload: {},
          },
        ),
      );
      await writeEvents(db, 1);
      const server = fakeServer(() => 'APPLIED');
      /** `null`: el latido falla. */
      let capabilities: string[] | undefined | null;
      const transport: SyncTransport = {
        push: server.transport.push,
        serverInfo: async () => {
          if (capabilities === null) {
            throw new SyncTransportError('server', 'falla');
          }
          return { ...(await server.transport.serverInfo()), capabilities };
        },
      };
      return {
        raw,
        worker: new SyncWorker(db, transport, ctx, { batchSize }),
        announce: (value: string[] | undefined | null) => {
          capabilities = value;
        },
        sentSeqs: () =>
          server.received.map((r) => r.events.map((e) => e.localSeq)),
      };
    }

    it('los retiene sin frenar a los demás y los envía al anunciarse', async () => {
      const { raw, worker, announce, sentSeqs } = await setup();
      for (const old of [undefined, [], ['lastReceivedSeq']]) {
        announce(old);
        await worker.checkClock();
        await worker.drain();
      }
      expect(sentSeqs()).toEqual([[1, 3]]);
      expect(outbox(raw).map((r) => [r.status, r.attempts])).toEqual([
        ['APPLIED', 0],
        ['PENDING', 0],
        ['APPLIED', 0],
      ]);

      announce(['drawerOpened']);
      await worker.checkClock();
      expect(await worker.drain()).toMatchObject({ applied: 1 });
      expect(sentSeqs()).toEqual([[1, 3], [2]]);
    });

    it('sin un latido previo no los envía; si uno falla, vale el anterior', async () => {
      const { worker, announce, sentSeqs } = await setup();
      announce(null);
      await worker.checkClock();
      await worker.drain();
      expect(sentSeqs()).toEqual([[1, 3]]);

      announce(['drawerOpened']);
      await worker.checkClock();
      announce(null);
      await worker.checkClock();
      await worker.drain();
      expect(sentSeqs()).toEqual([[1, 3], [2]]);
    });

    it('los vuelve a retener si el backend se revierte, aunque ya estén en SENT', async () => {
      const { raw, worker, announce, sentSeqs } = await setup();
      raw.exec("UPDATE outbox SET status = 'SENT' WHERE local_seq = 2");
      announce(['drawerOpened']);
      await worker.checkClock();
      announce(['lastReceivedSeq']);
      await worker.checkClock();
      await worker.drain();
      expect(sentSeqs()).toEqual([[1, 3]]);
      expect(outbox(raw)[1].status).toBe('SENT');
    });

    it('un lote lleno de retenidos no tapa las ventas que siguen', async () => {
      const { worker, announce, sentSeqs } = await setup(1);
      announce([]);
      await worker.checkClock();
      await worker.drain();
      expect(sentSeqs()).toEqual([[1], [3]]);
    });
  });

  it('retiene el cierre del turno hasta que el servidor entienda los movimientos de efectivo', async () => {
    const { db, raw } = openTestDatabase();
    await db.transaction(async (tx) => {
      for (const eventType of [
        SHIFT_OPENED,
        CASH_MOVEMENT_RECORDED,
        SHIFT_CLOSED,
        SHIFT_OPENED,
      ]) {
        await appendToOutbox(
          tx,
          { terminalId: TERMINAL, now: ctx.now },
          {
            eventType,
            aggregateType: 'CashShift',
            aggregateId: newId(),
            payload: {},
          },
        );
      }
    });
    const server = fakeServer(() => 'APPLIED');
    let capabilities = ['cashShifts'];
    const worker = new SyncWorker(
      db,
      {
        push: server.transport.push,
        serverInfo: async () => ({
          ...(await server.transport.serverInfo()),
          capabilities,
        }),
      },
      ctx,
    );
    const sent = () =>
      server.received.map((r) => r.events.map((e) => e.localSeq));
    await worker.checkClock();
    await worker.drain();
    expect(sent()).toEqual([[1, 4]]);
    expect(outbox(raw)[2]).toMatchObject({ status: 'PENDING', attempts: 0 });
    capabilities = ['cashShifts', 'cashMovements'];
    await worker.checkClock();
    await worker.drain();
    expect(sent()).toEqual([
      [1, 4],
      [2, 3],
    ]);
  });

  it('activa los turnos la primera vez que el servidor los anuncia, y no los desactiva', async () => {
    const { db, raw } = openTestDatabase();
    const server = fakeServer(() => 'APPLIED');
    let capabilities: string[] = [];
    const worker = new SyncWorker(
      db,
      {
        push: server.transport.push,
        serverInfo: async () => ({
          ...(await server.transport.serverInfo()),
          capabilities,
        }),
      },
      ctx,
    );
    const since = () =>
      (
        raw.prepare('SELECT cash_shifts_since AS s FROM sync_state').get() as {
          s: string | null;
        }
      ).s;
    await worker.checkClock();
    expect(since()).toBeNull();
    capabilities = ['cashShifts'];
    await worker.checkClock();
    const first = since();
    expect(first).toBe(new Date(clock).toISOString());
    clock += 1000;
    await worker.checkClock();
    capabilities = [];
    await worker.checkClock();
    expect(since()).toBe(first);
  });

  it('sin red, los eventos quedan en SENT, se marca offline y se reenvían después', async () => {
    const { db, raw } = openTestDatabase();
    await writeEvents(db, 2);
    const offline: SyncTransport = {
      serverInfo: async () => {
        throw new SyncTransportError('network', 'sin red');
      },
      push: async () => {
        throw new SyncTransportError('network', 'sin red');
      },
    };
    expect(await new SyncWorker(db, offline, ctx).pushOnce()).toMatchObject({
      networkError: true,
    });
    expect(outbox(raw).map((r) => r.status)).toEqual(['SENT', 'SENT']);
    expect(raw.prepare('SELECT online FROM sync_state').get()).toEqual({
      online: 0,
    });

    const server = fakeServer(() => 'APPLIED');
    expect(
      await new SyncWorker(db, server.transport, ctx).drain(),
    ).toMatchObject({
      applied: 2,
    });
    expect(outbox(raw).map((r) => r.status)).toEqual(['APPLIED', 'APPLIED']);
  });

  it('FAILED y CONFLICT vuelven a PENDING con attempts; no frenan a los siguientes', async () => {
    const { db, raw } = openTestDatabase();
    await writeEvents(db, 3);
    const statuses = ['FAILED', 'CONFLICT', 'APPLIED'] as const;
    const server = fakeServer((_, i) => statuses[i]);
    expect(
      await new SyncWorker(db, server.transport, ctx).pushOnce(),
    ).toMatchObject({
      applied: 1,
      failed: 1,
      conflicts: 1,
    });
    expect(outbox(raw)).toEqual([
      expect.objectContaining({ status: 'PENDING', attempts: 1 }),
      expect.objectContaining({
        status: 'PENDING',
        attempts: 1,
        last_error: 'CONFLICT: TECHNICAL_ERROR',
      }),
      expect.objectContaining({ status: 'APPLIED' }),
    ]);
  });

  it('REJECTED queda así y no se reenvía', async () => {
    const { db, raw } = openTestDatabase();
    await writeEvents(db, 1);
    const server = fakeServer(() => 'REJECTED');
    const worker = new SyncWorker(db, server.transport, ctx);
    await worker.pushOnce();
    expect(outbox(raw)[0]).toMatchObject({ status: 'REJECTED' });
    expect(await worker.pushOnce()).toMatchObject({ sent: 0 });
  });

  it('drain se detiene si un lote no confirma nada, sin ciclo infinito', async () => {
    const { db } = openTestDatabase();
    await writeEvents(db, 2);
    const server = fakeServer(() => 'FAILED');
    const total = await new SyncWorker(db, server.transport, ctx).drain();
    expect(total).toMatchObject({ applied: 0, failed: 2 });
    expect(server.received).toHaveLength(1);
  });

  it('respeta el tamaño de lote', async () => {
    const { db } = openTestDatabase();
    await writeEvents(db, 5);
    const server = fakeServer(() => 'APPLIED');
    await new SyncWorker(db, server.transport, ctx, { batchSize: 2 }).drain();
    expect(server.received.map((r) => r.events.length)).toEqual([2, 2, 1]);
  });

  it('guarda el desfase del reloj contra la hora del servidor (no contra occurredAt)', async () => {
    const { db, raw } = openTestDatabase();
    await writeEvents(db, 1);
    // El servidor va 7 minutos adelante del dispositivo.
    const server = fakeServer(
      () => 'APPLIED',
      () => new Date(clock + 7 * 60_000).toISOString(),
    );
    await new SyncWorker(db, server.transport, ctx).pushOnce();
    expect(
      raw
        .prepare(
          'SELECT clock_skew_ms, online, server_protocol_min FROM sync_state',
        )
        .get(),
    ).toEqual({
      clock_skew_ms: -7 * 60_000,
      online: 1,
      server_protocol_min: 1,
    });
  });

  it('los conflictos quedan en revisión y no bloquean el lote (head-of-line)', async () => {
    const { db, raw } = openTestDatabase();
    const ids = await writeEvents(db, 5);
    const conflicted = new Set(ids.slice(0, 3));
    const server = fakeServer((eventId) =>
      conflicted.has(eventId) ? 'CONFLICT' : 'APPLIED',
    );
    const worker = new SyncWorker(db, server.transport, ctx, { batchSize: 3 });
    await worker.pushOnce(); // lote 1: tres conflictos
    expect(await worker.pushOnce()).toMatchObject({ applied: 2 }); // lote 2: los siguientes
    expect(
      raw
        .prepare('SELECT COUNT(*) AS n FROM outbox WHERE needs_review = 1')
        .get(),
    ).toEqual({ n: 3 });
  });

  it('un FAILED espera antes de reintentarse (sin martillar al servidor)', async () => {
    const { db, raw } = openTestDatabase();
    await writeEvents(db, 1);
    const server = fakeServer(() => 'FAILED');
    const worker = new SyncWorker(db, server.transport, ctx, {
      retryBaseMs: 60_000,
    });
    await worker.pushOnce();
    expect(await worker.pushOnce()).toMatchObject({ sent: 0 }); // aún esperando
    clock += 61_000;
    expect(await worker.pushOnce()).toMatchObject({ sent: 1 });
    expect(outbox(raw)[0]).toMatchObject({ attempts: 2 });
  });

  it('un error del servidor (no de red) no marca la caja sin conexión', async () => {
    const { db, raw } = openTestDatabase();
    await writeEvents(db, 1);
    const broken: SyncTransport = {
      serverInfo: async () => ({
        serverTime: new Date(clock).toISOString(),
        serverProtocolMin: 1,
      }),
      push: async () => {
        throw new SyncTransportError(
          'server',
          'El servidor de sync respondió 400',
        );
      },
    };
    const worker = new SyncWorker(db, broken, ctx);
    await worker.checkClock();
    expect(await worker.pushOnce()).toMatchObject({
      serverError: true,
      networkError: false,
      authError: false,
      authCode: null,
    });
    expect(raw.prepare('SELECT online FROM sync_state').get()).toEqual({
      online: 1,
    });
  });

  it('si el servidor rechaza la identidad de la caja, los eventos quedan en el outbox y la caja sigue online', async () => {
    const { db, raw } = openTestDatabase();
    await writeEvents(db, 3);
    for (const code of ['NOT_PAIRED', 'DEVICE_AUTH_FAILED', 'FORBIDDEN']) {
      const rejected: SyncTransport = {
        serverInfo: async () => ({
          serverTime: new Date(clock).toISOString(),
          serverProtocolMin: 1,
        }),
        push: async () => {
          throw new SyncTransportError('auth', 'Identidad rechazada', code);
        },
      };
      const worker = new SyncWorker(db, rejected, ctx);
      await worker.checkClock();
      expect(await worker.pushOnce()).toMatchObject({
        sent: 3,
        applied: 0,
        rejected: 0,
        networkError: false,
        serverError: false,
        authError: true,
        authCode: code,
      });
      // Nada se pierde ni se da por confirmado: se reenvía al emparejar.
      expect(
        raw
          .prepare(
            'SELECT status, attempts, acked_at FROM outbox ORDER BY local_seq',
          )
          .all(),
      ).toEqual(Array(3).fill({ status: 'SENT', attempts: 0, acked_at: null }));
      expect(raw.prepare('SELECT online FROM sync_state').get()).toEqual({
        online: 1,
      });
    }
  });

  it('una fila corrupta del outbox se aparta y no traba a las demás', async () => {
    const { db, raw } = openTestDatabase();
    await writeEvents(db, 2);
    raw
      .prepare(`UPDATE outbox SET payload = '{roto' WHERE local_seq = 1`)
      .run();
    const server = fakeServer(() => 'APPLIED');
    expect(
      await new SyncWorker(db, server.transport, ctx).pushOnce(),
    ).toMatchObject({
      sent: 1,
      applied: 1,
    });
    expect(outbox(raw)[0]).toMatchObject({ last_error: 'CORRUPT_PAYLOAD' });
  });

  it('solo un envío a la vez: un segundo pushOnce simultáneo no hace nada', async () => {
    const { db } = openTestDatabase();
    await writeEvents(db, 1);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const server = fakeServer(() => 'APPLIED');
    const slow: SyncTransport = {
      serverInfo: server.transport.serverInfo,
      push: async (req) => {
        await gate;
        return server.transport.push(req);
      },
    };
    const worker = new SyncWorker(db, slow, ctx);
    const first = worker.pushOnce();
    await new Promise((r) => setTimeout(r, 10));
    expect(await worker.pushOnce()).toMatchObject({ skipped: true });
    release();
    expect(await first).toMatchObject({ applied: 1 });
  });

  it('una respuesta tardía no devuelve a PENDING un evento ya APPLIED', async () => {
    const { db, raw } = openTestDatabase();
    await writeEvents(db, 1);
    await new SyncWorker(
      db,
      fakeServer(() => 'APPLIED').transport,
      ctx,
    ).pushOnce();
    // Respuesta vieja de otro envío que llega después con FAILED.
    const late = new SyncWorker(db, fakeServer(() => 'FAILED').transport, ctx);
    const event = raw.prepare('SELECT event_id FROM outbox').get() as {
      event_id: string;
    };
    await db.transaction((tx) =>
      (
        late as unknown as {
          applyResult: (t: unknown, r: unknown, d: Date) => Promise<void>;
        }
      ).applyResult(
        tx,
        { eventId: event.event_id, status: 'FAILED', error: 'TECHNICAL_ERROR' },
        new Date(clock),
      ),
    );
    expect(outbox(raw)[0]).toMatchObject({ status: 'APPLIED' });
  });

  it('el latido mide el reloj aunque el outbox esté vacío, y sin red marca offline', async () => {
    const { db, raw } = openTestDatabase();
    const server = fakeServer(
      () => 'APPLIED',
      () => new Date(clock - 2 * 60_000).toISOString(), // servidor 2 min atrás
    );
    expect(await new SyncWorker(db, server.transport, ctx).checkClock()).toBe(
      'online',
    );
    expect(
      raw.prepare('SELECT clock_skew_ms, online FROM sync_state').get(),
    ).toEqual({
      clock_skew_ms: 2 * 60_000,
      online: 1,
    });
    const offline: SyncTransport = {
      serverInfo: async () => {
        throw new SyncTransportError('network', 'sin red');
      },
      push: async () => {
        throw new SyncTransportError('network', 'sin red');
      },
    };
    expect(await new SyncWorker(db, offline, ctx).checkClock()).toBe('offline');
    expect(
      raw.prepare('SELECT clock_skew_ms, online FROM sync_state').get(),
    ).toEqual({
      clock_skew_ms: 2 * 60_000, // se conserva la última medición
      online: 0,
    });
  });
});

describe('createGraphqlSyncTransport', () => {
  const request: SyncPushRequest = {
    terminalId: TERMINAL,
    deviceSentAt: new Date(clock).toISOString(),
    appVersion: 'test',
    protocolVersion: 1,
    events: [],
  };

  it('envía la mutación syncPush y devuelve sus datos', async () => {
    const calls: { url: string; body: string }[] = [];
    const fetch: FetchLike = async (url, init) => {
      calls.push({ url, body: init.body });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            syncPush: { serverTime: 'x', serverProtocolMin: 1, results: [] },
          },
        }),
      };
    };
    const transport = createGraphqlSyncTransport({
      url: 'http://servidor/api/graphql',
      fetch,
    });
    await expect(transport.push(request)).resolves.toMatchObject({
      serverProtocolMin: 1,
    });
    expect(calls[0].url).toBe('http://servidor/api/graphql');
    expect(JSON.parse(calls[0].body).variables.input).toEqual(request);
  });

  it('una petición colgada vence, se aborta y cuenta como falla de red', async () => {
    let signal: { aborted?: boolean } | undefined;
    const hanging: FetchLike = (_url, init) => {
      signal = init.signal as { aborted?: boolean };
      return new Promise(() => undefined); // conexión medio abierta: nunca responde
    };
    const transport = createGraphqlSyncTransport({
      url: 'u',
      fetch: hanging,
      timeoutMs: 30,
    });
    await expect(transport.push(request)).rejects.toMatchObject({
      kind: 'network',
    });
    expect(signal?.aborted).toBe(true);
  });

  it('distingue la falla de red de la respuesta del servidor con error', async () => {
    const failing = (impl: FetchLike) =>
      createGraphqlSyncTransport({ url: 'u', fetch: impl }).push(request);
    await expect(
      failing(async () => Promise.reject(new Error('ECONNREFUSED'))),
    ).rejects.toMatchObject({ name: 'SyncTransportError', kind: 'network' });
    await expect(
      failing(async () => ({ ok: false, status: 502, json: async () => ({}) })),
    ).rejects.toMatchObject({ kind: 'server' });
    await expect(
      failing(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ errors: [{}] }),
      })),
    ).rejects.toMatchObject({ kind: 'server' });
  });
});

afterEach(() => {
  clock += 1000;
});
