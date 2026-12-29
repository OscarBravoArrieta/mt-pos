// Impresoras de la caja contra SQLite real con las migraciones del disco.
import { openNodeLocalDatabase } from '@mt-pos/pos-local-db/testing';
import { type PrinterConfig, PrinterError } from './hardware-port';
import {
  PRINTER_SESSION_MS,
  PrinterAdmin,
  type PrinterUnlockFailure,
} from './printer-admin';
import {
  isLocalNetworkAddress,
  parsePrinterDraft,
  type PrinterDraft,
  PrinterStore,
} from './printer-store';

const draft = (patch: Partial<PrinterDraft> = {}): PrinterDraft => ({
  name: 'Mostrador',
  profileId: 'generic-80mm',
  connection: { kind: 'network', host: '192.168.1.50', port: 9100 },
  receipt: false,
  opensDrawer: false,
  ...patch,
});

function setup() {
  const { db, raw } = openNodeLocalDatabase();
  const clock = { ms: Date.parse('2026-12-28T15:00:00.000Z') };
  const now = () => new Date(clock.ms);
  const store = new PrinterStore(db, now);
  const applied: (readonly PrinterConfig[])[] = [];
  const pulses: string[] = [];
  const records: string[] = [];
  const state: {
    denied: PrinterUnlockFailure | null;
    offline: boolean;
    recordFails: boolean;
  } = { denied: null, offline: false, recordFails: false };
  const admin = new PrinterAdmin({
    store,
    now,
    hardware: {
      print: async (id) => {
        if (state.offline) throw new PrinterError('offline', 'apagada');
        pulses.push(id);
      },
    },
    listUsers: async () => [{ id: 'u1', name: 'Ana' }],
    authorize: async () =>
      state.denied ? { failure: state.denied, lockedUntil: 'luego' } : null,
    recordDrawerTest: async (userId, printerId) => {
      if (state.recordFails) throw new Error('disco lleno');
      records.push(`${userId}:${printerId}`);
    },
    onChange: (printers) => applied.push(printers),
  });
  const unlock = async () => {
    const result = await admin.unlock('u1', '482915');
    if (!result.ok) throw new Error(result.failure);
    return result.value.session;
  };
  return { raw, clock, store, admin, applied, pulses, records, state, unlock };
}

describe('isLocalNetworkAddress', () => {
  it.each([
    '10.0.0.5',
    '172.16.0.1',
    '172.31.255.254',
    '192.168.0.100',
    '169.254.1.1',
    '127.0.0.1',
  ])('acepta %s', (host) => expect(isLocalNetworkAddress(host)).toBe(true));

  it.each([
    '8.8.8.8',
    '172.32.0.1',
    '172.15.0.1',
    '192.169.0.1',
    '0.0.0.0',
    '255.255.255.255',
    'impresora.local',
    '192.168.1',
    '192.168.1.256',
    '010.0.0.5',
    '10.0.0.5:9100',
    '',
  ])('rechaza «%s»', (host) => expect(isLocalNetworkAddress(host)).toBe(false));
});

describe('parsePrinterDraft', () => {
  it('recorta el nombre y completa el puerto', () => {
    expect(
      parsePrinterDraft({
        ...draft({ name: '  Caja  ' }),
        connection: { kind: 'network', host: ' 10.0.0.5 ' },
      }),
    ).toMatchObject({
      name: 'Caja',
      connection: { kind: 'network', host: '10.0.0.5', port: 9100 },
    });
  });

  it.each([
    ['INVALID_NAME', { name: ' ' }],
    ['INVALID_NAME', { name: 'x'.repeat(61) }],
    ['INVALID_PROFILE', { profileId: 'otro' }],
    ['INVALID_ADDRESS', { connection: null }],
    ['INVALID_ADDRESS', { connection: { kind: 'network', host: '8.8.8.8' } }],
    ['INVALID_ADDRESS', { connection: { kind: 'bluetooth', address: 'x' } }],
    [
      'INVALID_PORT',
      { connection: { kind: 'network', host: '10.0.0.5', port: 70_000 } },
    ],
    [
      'INVALID_PORT',
      { connection: { kind: 'network', host: '10.0.0.5', port: '9100' } },
    ],
  ])('%s', (code, patch) => {
    expect(() => parsePrinterDraft({ ...draft(), ...patch })).toThrow(code);
  });
});

describe('PrinterStore', () => {
  it('siempre hay como máximo una de tiquetes, y la primera lo es sola', async () => {
    const { store } = setup();
    const receipts = async () =>
      (await store.list()).filter((p) => p.receipt).map((p) => p.name);
    const first = await store.save(draft({ name: 'A' }), 'u1');
    expect(await receipts()).toEqual(['A']);
    // Desmarcarla no deja la caja sin impresora de tiquetes.
    await store.save(draft({ id: first, name: 'A' }), 'u1');
    expect(await receipts()).toEqual(['A']);
    const second = await store.save(draft({ name: 'B', receipt: true }), 'u1');
    expect(await receipts()).toEqual(['B']);
    // Quedan dos sin marcar: elige una persona. Con una sola, es esa.
    await store.save(draft({ name: 'C' }), 'u1');
    await store.remove(second, 'u1');
    expect(await receipts()).toEqual([]);
    await store.remove(first, 'u1');
    expect(await receipts()).toEqual(['C']);
  });

  it('importa printers.json una sola vez, aunque luego se quiten todas', async () => {
    const { store } = setup();
    const legacy = [draft({ id: 'caja', receipt: true })];
    expect(await store.importOnce(legacy)).toBe(1);
    expect(await store.importOnce(legacy)).toBe(0);
    await store.remove('caja', 'u1');
    expect(await store.importOnce(legacy)).toBe(0);
    expect(await store.list()).toEqual([]);
  });

  it('no cambia ni quita una que no existe', async () => {
    const { store } = setup();
    await expect(store.save(draft({ id: 'x' }), 'u1')).rejects.toThrow(
      'UNKNOWN_PRINTER',
    );
    await expect(store.remove('x', 'u1')).rejects.toThrow('UNKNOWN_PRINTER');
  });
});

describe('PrinterAdmin', () => {
  it('sin PIN válido no entrega direcciones ni cambia nada', async () => {
    const t = setup();
    t.state.denied = 'NOT_ALLOWED';
    expect(await t.admin.unlock('u1', '000')).toEqual({
      ok: false,
      failure: 'NOT_ALLOWED',
      lockedUntil: 'luego',
    });
    for (const result of [
      await t.admin.save('inventada', draft()),
      await t.admin.remove('inventada', 'x'),
      await t.admin.openDrawer('inventada', 'x'),
    ]) {
      expect(result).toEqual({ ok: false, failure: 'SESSION_EXPIRED' });
    }
    expect(await t.store.list()).toEqual([]);
  });

  it('guarda con el usuario que autorizó y aplica sin reiniciar', async () => {
    const t = setup();
    const session = await t.unlock();
    const saved = await t.admin.save(session, draft());
    expect(saved).toMatchObject({
      ok: true,
      value: [{ name: 'Mostrador', profileId: 'generic-80mm', receipt: true }],
    });
    expect(t.applied.at(-1)).toHaveLength(1);
    expect(t.raw.prepare('SELECT updated_by AS u FROM printer').get()).toEqual({
      u: 'u1',
    });
    expect(
      await t.admin.save(
        session,
        draft({ connection: { kind: 'network', host: '8.8.8.8', port: 9100 } }),
      ),
    ).toEqual({ ok: false, failure: 'INVALID_ADDRESS' });
    expect(t.applied).toHaveLength(1);
  });

  it('la sesión vence sin uso, al cerrarla y al abrir otra', async () => {
    const t = setup();
    const session = await t.unlock();
    t.clock.ms += PRINTER_SESSION_MS - 1;
    expect((await t.admin.save(session, draft())).ok).toBe(true);
    // El uso la renovó.
    t.clock.ms += PRINTER_SESSION_MS - 1;
    expect((await t.admin.save(session, draft())).ok).toBe(true);
    t.clock.ms += PRINTER_SESSION_MS;
    const expired = { ok: false, failure: 'SESSION_EXPIRED' };
    expect(await t.admin.save(session, draft())).toEqual(expired);

    const second = await t.unlock();
    const third = await t.unlock();
    expect(await t.admin.save(second, draft())).toEqual(expired);
    await t.admin.lock(third);
    expect(await t.admin.save(third, draft())).toEqual(expired);
  });

  it('abre el cajón solo en una impresora que lo tiene', async () => {
    const t = setup();
    const session = await t.unlock();
    const without = await t.store.save(draft(), 'u1');
    const withDrawer = await t.store.save(draft({ opensDrawer: true }), 'u1');
    expect(await t.admin.openDrawer(session, without)).toEqual({
      ok: false,
      failure: 'UNKNOWN_PRINTER',
    });
    expect((await t.admin.openDrawer(session, withDrawer)).ok).toBe(true);
    expect(t.pulses).toEqual([withDrawer]);
    expect(t.records).toEqual([`u1:${withDrawer}`]);
    // Sin registro no se abre.
    t.state.recordFails = true;
    expect(await t.admin.openDrawer(session, withDrawer)).toEqual({
      ok: false,
      failure: 'STORAGE',
    });
    expect(t.pulses).toEqual([withDrawer]);
    t.state.recordFails = false;
    t.state.offline = true;
    expect(await t.admin.openDrawer(session, withDrawer)).toEqual({
      ok: false,
      failure: 'PRINTER',
    });
  });

  it('un fallo de la base llega como STORAGE', async () => {
    const t = setup();
    const session = await t.unlock();
    t.raw.exec('DROP TABLE printer');
    expect(await t.admin.save(session, draft())).toEqual({
      ok: false,
      failure: 'STORAGE',
    });
  });
});
