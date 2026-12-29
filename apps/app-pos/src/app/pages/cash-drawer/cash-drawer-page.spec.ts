import { TestBed } from '@angular/core/testing';
import type {
  CashDrawerPort,
  DrawerRequest,
  DrawerResult,
  PrinterInfo,
} from '@mt-pos/pos-hardware';
import { HARDWARE } from '../printers/printer-bridges';
import { CASH_DRAWER, CashDrawerPage } from './cash-drawer-page';

const printer = (id: string, opensDrawer: boolean) =>
  ({ id, name: `Impresora ${id}`, opensDrawer }) as PrinterInfo;

async function render(
  options: {
    printers?: PrinterInfo[];
    result?: DrawerResult<null>;
    users?: { id: string; name: string }[];
  } | null = {},
) {
  const requests: DrawerRequest[] = [];
  const drawer: CashDrawerPort = {
    users: async () => ({
      ok: true,
      value: options?.users ?? [{ id: 'u1', name: 'Ana' }],
    }),
    open: async (request) => {
      requests.push(request);
      return options?.result ?? { ok: true, value: null };
    },
  };
  const hardware = {
    listPrinters: async () =>
      options?.printers ?? [printer('cocina', false), printer('caja', true)],
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: HARDWARE, useValue: options && hardware },
      { provide: CASH_DRAWER, useValue: options && drawer },
    ],
  });
  const fixture = TestBed.createComponent(CashDrawerPage);
  const root = fixture.nativeElement as HTMLElement;
  const settle = async () => {
    for (let i = 0; i < 8; i++) await fixture.whenStable();
    fixture.detectChanges();
  };
  await settle();
  const input = (name: string) =>
    root.querySelector(`[name="${name}"]`) as HTMLInputElement;
  const set = async (values: Record<string, string>) => {
    for (const [name, value] of Object.entries(values)) {
      input(name).value = value;
      input(name).dispatchEvent(new Event('change'));
      await settle();
    }
  };
  const submit = async () => {
    root
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
  };
  return { root, requests, input, set, submit };
}

describe('CashDrawerPage', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('en el navegador explica que se abre desde la caja', async () => {
    const { root } = await render(null);
    expect(root.textContent).toContain('caja instalada');
  });

  it('sin cajón o sin usuarios con PIN no muestra el formulario', async () => {
    const none = await render({ printers: [printer('cocina', false)] });
    expect(none.root.textContent).toContain('Márquelo en');
    expect(none.root.querySelector('form')).toBeNull();
    TestBed.resetTestingModule();
    const noUsers = await render({ users: [] });
    expect(noUsers.root.textContent).toContain('usuario con PIN');
  });

  it('abre con motivo y PIN, y limpia el formulario', async () => {
    const page = await render();
    // Con un solo cajón no se pregunta cuál.
    expect(page.input('printer')).toBeNull();
    await page.set({ reason: 'GIVE_CHANGE', user: 'u1', pin: '482915' });
    await page.submit();
    expect(page.requests).toEqual([
      {
        userId: 'u1',
        pin: '482915',
        printerId: 'caja',
        reason: 'GIVE_CHANGE',
        note: null,
      },
    ]);
    expect(page.root.textContent).toContain('quedó registrada');
    expect(page.input('pin').value).toBe('');
    expect(page.input('reason').value).toBe('');
  });

  it('«Otro» pide escribir cuál; con dos cajones se elige', async () => {
    const page = await render({
      printers: [printer('a', true), printer('b', true)],
    });
    expect(page.input('note')).toBeNull();
    await page.set({ printer: 'b', reason: 'OTHER' });
    await page.set({ note: ' Moneda atascada ', user: 'u1', pin: '482915' });
    await page.submit();
    expect(page.requests[0]).toMatchObject({
      printerId: 'b',
      reason: 'OTHER',
      note: 'Moneda atascada',
    });
  });

  it.each([
    ['WRONG_PIN', 'PIN no es correcto'],
    ['NOT_ALLOWED', 'no puede abrir el cajón'],
    ['PRINTER', 'quedó registrada, pero'],
    ['STORAGE', 'el cajón no se abrió'],
  ] as const)('%s: lo explica y borra el PIN', async (failure, text) => {
    const page = await render({ result: { ok: false, failure } });
    await page.set({ reason: 'COUNT_CASH', user: 'u1', pin: '111111' });
    await page.submit();
    expect(page.root.querySelector('[role="alert"]')?.textContent).toContain(
      text,
    );
    expect(page.input('pin').value).toBe('');
    expect(page.input('reason').value).toBe('COUNT_CASH');
  });
});
