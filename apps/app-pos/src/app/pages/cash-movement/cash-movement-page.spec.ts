import { TestBed } from '@angular/core/testing';
import type {
  CashMovementRequest,
  CashMovementSaved,
  ShiftPort,
  ShiftResult,
  ShiftState,
} from '@mt-pos/pos-feature-sale/bridge';
import { SHIFT } from '../shift/shift-port';
import { CashMovementPage } from './cash-movement-page';

const users = [{ id: 'u1', name: 'Ana' }];
const open: ShiftState = {
  enabled: true,
  users,
  shift: {
    id: 's1',
    openedByName: 'Ana',
    openedAt: '2026-12-30T15:00:00.000Z',
    openingCash: '100000.00',
    methods: [],
  },
};
type Result = ShiftResult<CashMovementSaved> | Error;

async function render(state: ShiftState | null, results: Result[] = []) {
  const moves: CashMovementRequest[] = [];
  const queue = [...results];
  const port = {
    state: async () => ({ ok: true, value: state }),
    move: async (request: CashMovementRequest) => {
      moves.push(request);
      const result = queue.shift() ?? { ok: true, value: { drawer: 'opened' } };
      if (result instanceof Error) throw result;
      return result;
    },
  } as unknown as ShiftPort;
  TestBed.configureTestingModule({
    providers: [{ provide: SHIFT, useValue: state && port }],
  });
  const fixture = TestBed.createComponent(CashMovementPage);
  const root = fixture.nativeElement as HTMLElement;
  const settle = async () => {
    for (let i = 0; i < 8; i++) await fixture.whenStable();
    fixture.detectChanges();
  };
  await settle();
  const input = (name: string) =>
    root.querySelector(`[name="${name}"]`) as HTMLInputElement;
  const fill = async (values: Record<string, string>) => {
    for (const [name, value] of Object.entries(values)) {
      input(name).value = value;
      input(name).dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
    }
  };
  const choose = async (type: string) => {
    const radio = root.querySelector(
      `[name="type"][value="${type}"]`,
    ) as HTMLInputElement;
    radio.checked = true;
    radio.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
  };
  const submit = async () => {
    root
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
  };
  const text = (role: string) =>
    root.querySelector(`[role="${role}"]`)?.textContent ?? '';
  return { root, moves, input, fill, choose, submit, text };
}
const outflow = {
  reason: 'SUPPLIER_PAYMENT',
  amount: '12.000',
  note: 'Panadería',
  user: 'u1',
  pin: '482915',
};

describe('CashMovementPage', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('en el navegador o sin turno explica por qué no hay formulario', async () => {
    const browser = await render(null);
    expect(browser.root.textContent).toContain('caja instalada');
    TestBed.resetTestingModule();
    const closed = await render({ ...open, shift: null });
    expect(closed.root.textContent).toContain('primero abra un turno');
    expect(closed.root.querySelector('form')).toBeNull();
  });

  it('registra una salida, limpia el formulario y usa otro id para la siguiente', async () => {
    const page = await render(open);
    await page.fill(outflow);
    await page.submit();
    expect(page.moves).toEqual([
      {
        movementId: expect.any(String),
        shiftId: 's1',
        userId: 'u1',
        pin: '482915',
        type: 'CASH_OUT',
        amount: '12000',
        reason: 'SUPPLIER_PAYMENT',
        note: 'Panadería',
      },
    ]);
    expect(page.text('status')).toContain('Salida de $ 12.000 registrada');
    expect(page.input('amount').value).toBe('');
    expect(page.input('reason').value).toBe('');
    await page.fill(outflow);
    await page.submit();
    expect(page.moves[1]?.movementId).not.toBe(page.moves[0]?.movementId);
  });

  it('cada tipo ofrece sus motivos, y la nota solo se exige donde hace falta', async () => {
    const page = await render(open);
    const options = () =>
      [...page.root.querySelectorAll('[name="reason"] option')].map(
        (o) => (o as HTMLOptionElement).value,
      );
    expect(options()).toContain('WITHDRAWAL');
    expect(page.input('note').required).toBe(true);
    await page.fill({ reason: 'WITHDRAWAL' });
    expect(page.input('note').required).toBe(false);
    await page.choose('CASH_IN');
    expect(options()).toEqual(['', 'ADD_CHANGE', 'CORRECTION', 'OTHER']);
    expect(page.input('reason').value).toBe('');
  });

  it('si se pierde la respuesta, el reintento lleva el mismo id', async () => {
    const page = await render(open, [new Error('ventana recargada')]);
    await page.fill(outflow);
    await page.submit();
    expect(page.text('alert')).toContain('No se pudo');
    expect(page.input('pin').value).toBe('');
    await page.fill({ pin: '482915' });
    await page.submit();
    expect(page.moves[1]?.movementId).toBe(page.moves[0]?.movementId);
  });

  it('si el cajón falla, dice que ya quedó registrada', async () => {
    const page = await render(open, [
      { ok: true, value: { drawer: 'failed' } },
    ]);
    await page.fill(outflow);
    await page.submit();
    expect(page.text('status')).toContain('No la registre otra vez');
  });

  it('un valor que no se entiende no se envía; un fallo conserva lo escrito', async () => {
    const page = await render(open, [{ ok: false, failure: 'WRONG_PIN' }]);
    await page.fill({ ...outflow, amount: '100.50' });
    await page.submit();
    expect(page.moves).toEqual([]);
    expect(page.text('alert')).toContain('en pesos');
    await page.fill({ amount: '12.000' });
    await page.submit();
    expect(page.text('alert')).toContain('PIN no es correcto');
    expect(page.input('note').value).toBe('Panadería');
    expect(page.input('pin').value).toBe('');
  });
});
