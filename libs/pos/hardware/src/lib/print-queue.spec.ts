// Cola de impresión contra SQLite real con las migraciones locales del disco.
import { openNodeLocalDatabase } from '@mt-pos/pos-local-db/testing';
import type { LocalDatabase } from '@mt-pos/pos-sync';
import { MAX_PRINT_BYTES } from './hardware-bridge';
import { PrinterError, type PrinterErrorKind } from './hardware-port';
import { PRINT_GIVE_UP_MS, PrintQueue } from './print-queue';

const START = Date.parse('2026-12-28T15:00:00.000Z');
const DAY = 24 * 60 * 60_000;

/** Caja con reloj, temporizadores e impresoras manuales. */
function setup(local = openNodeLocalDatabase()) {
  const clock = { ms: START };
  const timers = new Set<{ at: number; run: () => void }>();
  const sent: string[] = [];
  /** Lo que responde cada impresora; sin entrada, imprime. */
  const down = new Map<string, PrinterErrorKind | Error>();
  const errors: unknown[] = [];
  /** Si está, el envío espera esta promesa (impresora lenta). */
  const gate: { wait: Promise<void> | null } = { wait: null };
  let active = 0;
  const db: LocalDatabase = {
    transaction: async (work, options) => {
      active++;
      try {
        return await local.db.transaction(work, options);
      } finally {
        active--;
      }
    },
  };
  const create = () =>
    new PrintQueue({
      db,
      now: () => new Date(clock.ms),
      hardware: {
        print: async (printerId, bytes) => {
          sent.push(`${printerId}:${bytes.join(',')}`);
          await gate.wait;
          const failure = down.get(printerId);
          if (failure instanceof Error) throw failure;
          if (failure) throw new PrinterError(failure, 'falla de prueba');
        },
      },
      schedule: (run, ms) => {
        const timer = { at: clock.ms + ms, run };
        timers.add(timer);
        return { cancel: () => timers.delete(timer) };
      },
      onError: (error) => errors.push(error),
    });
  /** Espera a que la cola quede quieta: varias vueltas sin transacciones. */
  const settle = async () => {
    for (let quiet = 0; quiet < 5; quiet = active ? 0 : quiet + 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  /** Avanza el reloj disparando los temporizadores en su momento. */
  const advance = async (ms: number) => {
    const end = clock.ms + ms;
    for (;;) {
      const [next] = [...timers].sort((a, b) => a.at - b.at);
      if (!next || next.at > end) break;
      timers.delete(next);
      clock.ms = Math.max(clock.ms, next.at);
      next.run();
      await settle();
    }
    clock.ms = end;
  };
  const rows = () =>
    local.raw
      .prepare(
        'SELECT status, attempts, last_error_kind AS error, sending_at FROM print_job ORDER BY rowid',
      )
      .all();
  return {
    ...local,
    clock,
    timers,
    sent,
    down,
    errors,
    gate,
    create,
    settle,
    advance,
    rows,
  };
}

const job = (byte: number, printerId = 'caja') => ({
  printerId,
  kind: 'RECEIPT' as const,
  bytes: new Uint8Array([27, byte, 255]),
});

describe('PrintQueue', () => {
  it('guarda el trabajo, lo envía con los mismos bytes y lo marca impreso', async () => {
    const t = setup();
    const queue = t.create();
    await queue.start();
    await queue.enqueue(job(0));
    await t.settle();
    expect(t.sent).toEqual(['caja:27,0,255']);
    expect(t.rows()).toMatchObject([{ status: 'PRINTED', sending_at: null }]);
    expect(await queue.list()).toEqual([]);
    expect(t.timers.size).toBe(0);
  });

  it('reintenta a los 2 s, duplica la espera hasta 1 minuto e imprime al volver', async () => {
    const t = setup();
    const queue = t.create();
    t.down.set('caja', 'offline');
    await queue.start();
    await queue.enqueue(job(1));
    await t.settle();
    const waits: number[] = [];
    for (let i = 0; i < 7; i++) {
      const [timer] = t.timers;
      waits.push(timer.at - t.clock.ms);
      await t.advance(timer.at - t.clock.ms);
    }
    expect(waits).toEqual([2, 4, 8, 16, 32, 60, 60].map((s) => s * 1000));
    expect(await queue.list()).toMatchObject([
      { status: 'PENDING', errorKind: 'offline', attempts: 8 },
    ]);
    t.down.clear();
    await t.advance(60_000);
    expect(t.rows()).toMatchObject([{ status: 'PRINTED', error: null }]);
  });

  it('a los 10 minutos deja de intentar, y el cajero lo puede reimprimir', async () => {
    const t = setup();
    const queue = t.create();
    t.down.set('caja', 'timeout');
    await queue.start();
    const id = await queue.enqueue(job(1));
    await t.settle();
    await t.advance(PRINT_GIVE_UP_MS + 60_000);
    expect(await queue.list()).toMatchObject([
      { id, status: 'FAILED', errorKind: 'timeout' },
    ]);
    expect(t.timers.size).toBe(0);

    t.down.clear();
    const before = t.sent.length;
    await t.advance(60 * 60_000);
    expect(t.sent).toHaveLength(before);
    expect(await queue.retry(id)).toBe(true);
    await t.settle();
    expect(t.sent).toHaveLength(before + 1);
    expect(await queue.retry(id)).toBe(false);
  });

  it('reimprimir conserva el número y la hora original, y da otros 10 minutos', async () => {
    const t = setup();
    const queue = t.create();
    t.down.set('caja', 'offline');
    await queue.start();
    const id = await queue.enqueue({ ...job(1), label: 'POS-128' });
    await t.settle();
    await t.advance(PRINT_GIVE_UP_MS + 60_000);
    await queue.retry(id);
    await t.settle();
    await t.advance(PRINT_GIVE_UP_MS - 60_000);
    const original = {
      id,
      label: 'POS-128',
      createdAt: new Date(START).toISOString(),
    };
    expect(await queue.list()).toMatchObject([
      { ...original, status: 'PENDING' },
    ]);
    await t.advance(2 * 60_000);
    expect(await queue.list()).toMatchObject([
      { ...original, status: 'FAILED' },
    ]);
  });

  it.each<[string, PrinterErrorKind | Error, PrinterErrorKind]>([
    ['uncertain', 'uncertain', 'uncertain'],
    ['un error sin tipo', new Error('EPIPE'), 'uncertain'],
    ['unsupported', 'unsupported', 'unsupported'],
    ['invalid', 'invalid', 'invalid'],
  ])('%s: no reintenta y sigue con el siguiente', async (_, failure, kind) => {
    const t = setup();
    const queue = t.create();
    t.down.set('caja', failure);
    await queue.start();
    const id = await queue.enqueue(job(1));
    await t.settle();
    t.down.clear();
    await queue.enqueue(job(2));
    await t.settle();
    await t.advance(PRINT_GIVE_UP_MS);
    expect(t.sent).toEqual(['caja:27,1,255', 'caja:27,2,255']);
    expect(await queue.list()).toMatchObject([
      { id, status: 'FAILED', errorKind: kind, attempts: 1 },
    ]);
    expect(await queue.dismiss(id)).toBe(true);
    expect(await queue.dismiss(id)).toBe(false);
    expect(await queue.list()).toEqual([]);
  });

  it('retoma lo pendiente tras reiniciar; lo que estaba enviándose queda por revisar', async () => {
    const t = setup();
    const first = t.create();
    // La caja «se apaga» con el primero a medio enviar.
    t.gate.wait = new Promise(() => undefined);
    await first.start();
    await first.enqueue(job(1));
    await first.enqueue(job(2));
    await t.settle();
    expect(t.sent).toEqual(['caja:27,1,255']);

    t.gate.wait = null;
    const second = t.create();
    await second.start();
    await t.settle();
    expect(t.sent).toEqual(['caja:27,1,255', 'caja:27,2,255']);
    expect(await second.list()).toMatchObject([
      { status: 'FAILED', errorKind: 'uncertain' },
    ]);
  });

  it('al abrir al día siguiente no imprime los tiquetes viejos', async () => {
    const t = setup();
    // Sin `start`: el trabajo queda guardado y nadie lo envía.
    await t.create().enqueue(job(1));
    t.clock.ms += DAY;
    const queue = t.create();
    await queue.start();
    await t.settle();
    expect(t.sent).toEqual([]);
    expect(await queue.list()).toMatchObject([{ status: 'FAILED' }]);
  });

  it('una impresora caída no frena a las demás, y cada una conserva su orden', async () => {
    const t = setup();
    const queue = t.create();
    t.down.set('caja', 'offline');
    await queue.start();
    await queue.enqueue(job(1));
    await queue.enqueue(job(2));
    await queue.enqueue(job(3, 'cocina'));
    await t.settle();
    expect(t.sent).toContain('cocina:27,3,255');
    expect(t.sent).not.toContain('caja:27,2,255');
    t.down.clear();
    t.sent.length = 0;
    await t.advance(60_000);
    expect(t.sent).toEqual(['caja:27,1,255', 'caja:27,2,255']);
  });

  it('un trabajo nuevo prueba la impresora sin esperar el turno', async () => {
    const t = setup();
    const queue = t.create();
    t.down.set('caja', 'offline');
    await queue.start();
    await queue.enqueue(job(1));
    await t.settle();
    await t.advance(40_000);
    t.down.clear();
    t.sent.length = 0;
    await queue.enqueue(job(2));
    await t.settle();
    expect(t.sent).toEqual(['caja:27,1,255', 'caja:27,2,255']);
    expect(t.timers.size).toBe(0);
  });

  it('si la base falla al guardar el resultado, no repite el tiquete', async () => {
    const t = setup();
    const queue = t.create();
    await queue.start();
    t.raw.exec(
      `CREATE TRIGGER rompe BEFORE UPDATE OF printed_at ON print_job
       BEGIN SELECT RAISE(ABORT, 'disco lleno'); END`,
    );
    await queue.enqueue(job(1));
    await t.settle();
    expect(t.errors).toHaveLength(1);
    t.raw.exec('DROP TRIGGER rompe');
    await t.advance(60_000);
    expect(t.sent).toEqual(['caja:27,1,255']);
    expect(await queue.list()).toMatchObject([
      { status: 'FAILED', errorKind: 'uncertain' },
    ]);
  });

  it('si el reloj retrocede, no deja trabajos intentándose por horas', async () => {
    const t = setup();
    const queue = t.create();
    t.down.set('caja', 'offline');
    await queue.start();
    await queue.enqueue(job(1));
    await t.settle();
    await queue.stop();
    t.clock.ms -= 3 * 60 * 60_000;
    const next = t.create();
    await next.start();
    await t.settle();
    expect(await next.list()).toMatchObject([{ status: 'FAILED' }]);
  });

  it('borra los impresos a los 7 días y los fallidos a los 30', async () => {
    const t = setup();
    const queue = t.create();
    await queue.start();
    await queue.enqueue(job(1));
    await t.settle();
    t.down.set('caja', 'uncertain');
    await queue.enqueue(job(2));
    await t.settle();
    await queue.stop();
    t.clock.ms += 8 * DAY;
    await t.create().start();
    expect(t.rows()).toMatchObject([{ status: 'FAILED' }]);
    t.clock.ms += 23 * DAY;
    await t.create().start();
    expect(t.rows()).toEqual([]);
  });

  it('stop espera el envío en curso y no programa más', async () => {
    const t = setup();
    const queue = t.create();
    let release = (): void => undefined;
    t.gate.wait = new Promise((resolve) => (release = resolve));
    t.down.set('caja', 'offline');
    await queue.start();
    await queue.enqueue(job(1));
    await t.settle();
    let stopped = false;
    const stopping = queue.stop().then(() => (stopped = true));
    await t.settle();
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(t.rows()).toMatchObject([{ status: 'PENDING', sending_at: null }]);
    expect(t.timers.size).toBe(0);
  });

  it('rechaza trabajos inválidos sin guardarlos', async () => {
    const t = setup();
    const queue = t.create();
    for (const bad of [
      { ...job(1), printerId: '' },
      { ...job(1), kind: 'DRAWER' as 'RECEIPT' },
      { ...job(1), bytes: new Uint8Array() },
      { ...job(1), bytes: 'texto' as unknown as Uint8Array },
      { ...job(1), bytes: new Uint8Array(MAX_PRINT_BYTES + 1) },
      { ...job(1), label: '' },
      { ...job(1), label: 'x'.repeat(41) },
      { ...job(1), label: 7 as unknown as string },
    ]) {
      await expect(queue.enqueue(bad)).rejects.toMatchObject({
        kind: 'invalid',
      });
    }
    expect(t.rows()).toEqual([]);
  });
});
