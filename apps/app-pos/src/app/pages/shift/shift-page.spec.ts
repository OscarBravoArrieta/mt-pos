import { TestBed } from '@angular/core/testing';
import type {
  ClosedShift,
  CloseShiftRequest,
  OpenShiftRequest,
  ShiftPort,
  ShiftResult,
  ShiftState,
} from '@mt-pos/pos-feature-sale/bridge';
import { ShiftPage } from './shift-page';
import { SHIFT } from './shift-port';

const users = [{ id: 'u1', name: 'Ana' }];
const closedState: ShiftState = { enabled: true, users, shift: null };
const openState: ShiftState = {
  enabled: true,
  users,
  shift: {
    id: 's1',
    openedByName: 'Ana',
    openedAt: '2026-12-29T15:00:00.000Z',
    openingCash: '100000.00',
    methods: [
      { id: 'cash', name: 'Efectivo', isCash: true },
      { id: 'card', name: 'Tarjeta', isCash: false },
    ],
  },
};
const line = (paymentMethodId: string, difference: string) => ({
  paymentMethodId,
  name: paymentMethodId,
  expected: '1000.00',
  counted: '500.00',
  difference,
});

async function render(
  states: ShiftState[] | null,
  results: {
    open?: ShiftResult<null>;
    close?: ShiftResult<ClosedShift>;
  } = {},
) {
  const opens: OpenShiftRequest[] = [];
  const closes: CloseShiftRequest[] = [];
  const queue = [...(states ?? [])];
  const port: ShiftPort = {
    state: async () => ({
      ok: true,
      value: (queue.length > 1 ? queue.shift() : queue[0]) as ShiftState,
    }),
    open: async (request) => {
      opens.push(request);
      return results.open ?? { ok: true, value: null };
    },
    close: async (request) => {
      closes.push(request);
      return (
        results.close ?? {
          ok: true,
          value: {
            shiftId: 's1',
            closedAt: 'x',
            cashIn: '0.00',
            cashOut: '3000.00',
            lines: [
              line('cash', '-500.00'),
              line('card', '0.00'),
              line('otro', '200.00'),
            ],
          },
        }
      );
    },
    move: async () => ({ ok: true, value: { drawer: 'none' } }),
  };
  TestBed.configureTestingModule({
    providers: [{ provide: SHIFT, useValue: states && port }],
  });
  const fixture = TestBed.createComponent(ShiftPage);
  const root = fixture.nativeElement as HTMLElement;
  const settle = async () => {
    for (let i = 0; i < 8; i++) await fixture.whenStable();
    fixture.detectChanges();
  };
  await settle();
  const input = (name: string) =>
    root.querySelector(`[name="${name}"]`) as HTMLInputElement;
  const type = (values: Record<string, string>) => {
    for (const [name, value] of Object.entries(values)) {
      input(name).value = value;
      input(name).dispatchEvent(new Event('input', { bubbles: true }));
    }
  };
  const submit = async () => {
    root
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
  };
  return { root, opens, closes, input, type, submit };
}

describe('ShiftPage', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('explica por qué no hay formulario', async () => {
    const browser = await render(null);
    expect(browser.root.textContent).toContain('caja instalada');
    TestBed.resetTestingModule();
    const off = await render([{ ...closedState, enabled: false }]);
    expect(off.root.textContent).toContain('todavía no maneja turnos');
    TestBed.resetTestingModule();
    const nobody = await render([{ ...closedState, users: [] }]);
    expect(nobody.root.textContent).toContain('usuario con PIN');
    expect(nobody.root.querySelector('form')).toBeNull();
  });

  it('abre con la base en pesos y muestra el turno', async () => {
    const page = await render([closedState, openState]);
    page.type({ user: 'u1', cash: '100.000', pin: '482915' });
    await page.submit();
    expect(page.opens).toEqual([
      { userId: 'u1', pin: '482915', openingCash: '100000' },
    ]);
    expect(page.root.textContent).toContain('Turno abierto por Ana');
    expect(page.root.textContent).toContain('$ 100.000');
  });

  it('un monto que no se entiende no se envía', async () => {
    const page = await render([closedState]);
    page.type({ user: 'u1', cash: '100.50', pin: '482915' });
    await page.submit();
    expect(page.opens).toEqual([]);
    expect(page.root.querySelector('[role="alert"]')?.textContent).toContain(
      'en pesos',
    );
  });

  it('cierra sumando billetes, y solo entonces muestra la diferencia', async () => {
    const page = await render([openState, closedState]);
    expect(page.root.textContent).not.toContain('Esperado');
    page.type({ 'd-cash-50000': '2', 'd-cash-500': '1' });
    expect(page.input('count-cash').value).toBe('100.500');
    page.type({ 'count-card': '0', user: 'u1', pin: '482915' });
    await page.submit();
    expect(page.closes).toEqual([
      {
        shiftId: 's1',
        userId: 'u1',
        pin: '482915',
        counts: [
          {
            paymentMethodId: 'cash',
            counted: '100500',
            denominations: { '500': 1, '50000': 2 },
          },
          { paymentMethodId: 'card', counted: '0', denominations: null },
        ],
        notes: null,
      },
    ]);
    const text = page.root.querySelector('[role="status"]')?.textContent;
    expect(text).toContain('Falta $ 500');
    expect(text).toContain('Cuadra');
    expect(text).toContain('Sobra $ 200');
    expect(text).toContain('salidas ($ 3.000)');
    expect(page.input('cash')).not.toBeNull();
  });

  it('si después se escribe el total a mano, no envía los billetes', async () => {
    const page = await render([openState]);
    page.type({ 'd-cash-50000': '2' });
    page.type({
      'count-cash': '90.000',
      'count-card': '0',
      user: 'u1',
      pin: '482915',
    });
    await page.submit();
    expect(page.closes[0]?.counts[0]).toEqual({
      paymentMethodId: 'cash',
      counted: '90000',
      denominations: null,
    });
  });

  it('con un fallo lo explica, borra el PIN y conserva el conteo', async () => {
    const page = await render([openState], {
      close: { ok: false, failure: 'NOT_ALLOWED' },
    });
    page.type({
      'count-cash': '90.000',
      'count-card': '0',
      user: 'u1',
      pin: '482915',
    });
    await page.submit();
    expect(page.root.querySelector('[role="alert"]')?.textContent).toContain(
      'quien lo abrió',
    );
    expect(page.input('pin').value).toBe('');
    expect(page.input('count-cash').value).toBe('90.000');
  });
});
