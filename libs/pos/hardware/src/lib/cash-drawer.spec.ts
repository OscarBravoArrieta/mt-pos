import { drawerPulseBytes, EscPosBuilder } from './escpos';
import { assertPrintable } from './escpos-guard';
import {
  CashDrawer,
  type DrawerRequest,
  openRegisterDrawer,
} from './cash-drawer';
import { type PrinterInfo, PrinterError } from './hardware-port';
import { GENERIC_80MM, PRINTER_PROFILES } from './printer-profile';
import { renderReceipt } from './receipt';

const info = (id: string, opensDrawer: boolean): PrinterInfo => ({
  id,
  name: id,
  profile: GENERIC_80MM,
  receipt: false,
  opensDrawer,
});

function setup() {
  /** Lo que pasó, en orden. */
  const log: string[] = [];
  const state = { denied: false, recordFails: false, offline: false };
  const drawer = new CashDrawer({
    hardware: {
      listPrinters: async () => [info('caja', true), info('cocina', false)],
      print: async (id, bytes) => {
        if (state.offline) throw new PrinterError('offline', 'apagada');
        expect(bytes).toEqual(drawerPulseBytes(GENERIC_80MM));
        log.push(`pulso ${id}`);
      },
    },
    listUsers: async () => [{ id: 'u1', name: 'Ana' }],
    authorize: async () => {
      log.push('pin');
      return state.denied ? { failure: 'WRONG_PIN' } : null;
    },
    record: async (o) => {
      if (state.recordFails) throw new Error('disco lleno');
      log.push(`registro ${o.userId} ${o.printerId} ${o.reason} ${o.note}`);
    },
  });
  const open = (patch: Partial<Record<keyof DrawerRequest, unknown>> = {}) =>
    drawer.open({
      userId: 'u1',
      pin: '482915',
      printerId: 'caja',
      reason: 'GIVE_CHANGE',
      note: null,
      ...patch,
    } as DrawerRequest);
  return { drawer, log, state, open };
}

describe('openRegisterDrawer', () => {
  it('abre el cajón de la impresora de tiquetes, o el único que haya', async () => {
    const opened: string[] = [];
    const hardware = (printers: PrinterInfo[]) => ({
      listPrinters: async () => printers,
      print: async (id: string, bytes: Uint8Array) => {
        expect(bytes).toEqual(drawerPulseBytes(GENERIC_80MM));
        opened.push(id);
      },
    });
    const receipt = { ...info('caja', true), receipt: true };
    await openRegisterDrawer(hardware([info('otra', true), receipt]));
    await openRegisterDrawer(
      hardware([info('cocina', false), info('b', true)]),
    );
    expect(opened).toEqual(['caja', 'b']);
    expect(await openRegisterDrawer(hardware([info('cocina', false)]))).toBe(
      'none',
    );
  });
});

describe('CashDrawer', () => {
  it('pide el PIN, registra y solo entonces abre, una vez', async () => {
    const t = setup();
    expect(await t.open()).toEqual({ ok: true, value: null });
    expect(t.log).toEqual([
      'pin',
      'registro u1 caja GIVE_CHANGE null',
      'pulso caja',
    ]);
  });

  it('sin PIN válido o sin registro no abre', async () => {
    const t = setup();
    t.state.denied = true;
    expect(await t.open()).toEqual({ ok: false, failure: 'WRONG_PIN' });
    t.state.denied = false;
    t.state.recordFails = true;
    expect(await t.open()).toEqual({ ok: false, failure: 'STORAGE' });
    expect(t.log).toEqual(['pin', 'pin']);
  });

  it('si la impresora falla, el intento queda registrado', async () => {
    const t = setup();
    t.state.offline = true;
    expect(await t.open()).toEqual({ ok: false, failure: 'PRINTER' });
    expect(t.log).toHaveLength(2);
  });

  it.each([
    ['INVALID_REASON', { reason: 'X' }],
    ['INVALID_REASON', { reason: 'OTHER' }],
    ['INVALID_REASON', { reason: 'OTHER', note: '  ' }],
    ['INVALID_REASON', { note: 'x'.repeat(201) }],
    // La prueba de impresora solo la registra la pantalla de impresoras.
    ['INVALID_REASON', { reason: 'PRINTER_TEST' }],
    ['NO_DRAWER', { printerId: 'cocina' }],
    ['NO_DRAWER', { printerId: 'otra' }],
    ['UNKNOWN_USER', { userId: 7 }],
    ['UNKNOWN_USER', { pin: null }],
  ])('%s con %o, sin gastar un intento de PIN', async (failure, patch) => {
    const t = setup();
    expect(await t.open(patch)).toEqual({ ok: false, failure });
    expect(t.log).toEqual([]);
  });
});

describe('assertPrintable', () => {
  const text = (length: number) => Array<number>(length).fill(0x41);
  const receipt = {
    header: ['Tienda Ñandú'],
    title: 'Tiquete',
    details: ['á é í'],
    lines: [],
    totals: [],
    payments: [],
    footer: ['Gracias'],
    qr: 'https://catalogo-vpfe.dian.gov.co/document/searchqr?documentkey=abc',
  };

  it('acepta los tiquetes de todos los perfiles', () => {
    for (const profile of PRINTER_PROFILES) {
      expect(() =>
        assertPrintable(renderReceipt(receipt, profile)),
      ).not.toThrow();
    }
  });

  it('rechaza el pulso, solo o dentro de un tiquete', () => {
    const pulse = drawerPulseBytes(GENERIC_80MM);
    expect(() => assertPrintable(pulse)).toThrow(PrinterError);
    const ticket = renderReceipt(receipt, GENERIC_80MM);
    expect(() =>
      assertPrintable(new Uint8Array([...ticket, ...pulse])),
    ).toThrow(PrinterError);
  });

  it('no confunde los puntos de una imagen con un pulso', () => {
    const bytes = new EscPosBuilder(GENERIC_80MM).init().build();
    const image = [0x1d, 0x76, 0x30, 0, 4, 0, 1, 0, 0x1b, 0x70, 0, 25];
    expect(() =>
      assertPrintable(new Uint8Array([...bytes, ...image])),
    ).not.toThrow();
  });

  it.each([
    ['DLE DC4, otra forma de abrir el cajón', [0x10, 0x14, 1, 0, 1]],
    ['comando desconocido', [0x1b, 0x3d, 1]],
    ['QR con un largo que pasa del final', [0x1d, 0x28, 0x6b, 200, 0, 0x31]],
    ['imagen cortada', [0x1d, 0x76, 0x30, 0, 48, 0, 128, 0, 1]],
    ['comando a medias', [0x1b]],
    // Con la cabecera cortada el largo salía negativo y la revisión se colgaba.
    ['QR sin largo tras texto', [...text(300), 0x1d, 0x28, 0x6b]],
    ['QR con medio largo tras texto', [...text(300), 0x1d, 0x28, 0x6b, 3]],
    [
      'imagen sin alto tras texto',
      [...text(13_000), 0x1d, 0x76, 0x30, 0, 48, 0, 1],
    ],
    ['BEL', [0x07]],
  ])('rechaza %s', (_name, bytes) => {
    expect(() => assertPrintable(new Uint8Array(bytes))).toThrow(PrinterError);
  });
});
