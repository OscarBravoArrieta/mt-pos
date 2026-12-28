import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { PrintJobInfo } from '@mt-pos/pos-hardware';
import { PrintQueueIndicator } from './print-queue-indicator';
import { PrintQueuePage } from './print-queue-page';
import { PRINT_BRIDGES, PRINT_QUEUE_POLL_MS } from './print-queue.service';

const job = (over: Partial<PrintJobInfo> = {}): PrintJobInfo => ({
  id: 'j1',
  printerId: 'p1',
  kind: 'RECEIPT',
  status: 'FAILED',
  errorKind: 'offline',
  attempts: 9,
  label: 'POS-128',
  createdAt: '2026-12-28T20:05:00.000Z',
  ...over,
});

/** Cola falsa del proceso principal, con una impresora «Mostrador». */
class FakeQueue {
  down = false;
  readonly retried: string[] = [];
  readonly dismissed: string[] = [];
  constructor(public jobs: PrintJobInfo[]) {}

  private reply<T>(value: T) {
    return this.down
      ? ({ ok: false, kind: 'storage', message: 'x' } as const)
      : ({ ok: true, value } as const);
  }
  readonly queue = {
    enqueue: async () => this.reply('j9'),
    list: async () => this.reply(this.jobs),
    retry: async (id: string) => {
      if (!this.down) {
        this.retried.push(id);
        this.jobs = this.jobs.map((j) =>
          j.id === id
            ? { ...j, status: 'PENDING', errorKind: null, attempts: 0 }
            : j,
        );
      }
      return this.reply(true);
    },
    dismiss: async (id: string) => {
      if (!this.down) {
        this.dismissed.push(id);
        this.jobs = this.jobs.filter((j) => j.id !== id);
      }
      return this.reply(true);
    },
  };
  readonly hardware = {
    listPrinters: async () =>
      ({ ok: true, value: [{ id: 'p1', name: 'Mostrador' }] }) as never,
  };
}

async function render(
  component: typeof PrintQueuePage | typeof PrintQueueIndicator,
  fake: FakeQueue | null,
) {
  TestBed.configureTestingModule({
    providers: [provideRouter([]), { provide: PRINT_BRIDGES, useValue: fake }],
  });
  const fixture = TestBed.createComponent<unknown>(component);
  const root = fixture.nativeElement as HTMLElement;
  const settle = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
    fixture.detectChanges();
  };
  fixture.detectChanges();
  await settle();
  const buttons = () =>
    [...root.querySelectorAll('button')].map((b) => b.textContent?.trim());
  const click = async (name: string) => {
    const target = [...root.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === name,
    );
    if (!target) throw new Error(`No hay botón «${name}»`);
    target.click();
    await settle();
  };
  return { root, settle, buttons, click };
}

describe('cola de impresión en pantalla', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });

  it('en el navegador explica que se revisa desde la caja', async () => {
    const { root } = await render(PrintQueuePage, null);
    expect(root.textContent).toContain('caja instalada');
  });

  it('sin trabajos lo dice', async () => {
    const { root } = await render(PrintQueuePage, new FakeQueue([]));
    expect(root.textContent).toContain('No hay impresiones pendientes');
  });

  it('un resultado dudoso pide mirar el papel; «Sí salió» lo quita', async () => {
    const fake = new FakeQueue([job({ errorKind: 'uncertain' })]);
    const page = await render(PrintQueuePage, fake);
    expect(page.root.textContent).toContain('Tiquete POS-128');
    expect(page.root.textContent).toContain('Mostrador');
    expect(page.root.textContent).toContain('Mire el papel');
    expect(page.buttons()).toEqual(['Sí salió', 'Imprimir otra vez']);
    await page.click('Sí salió');
    expect(fake.dismissed).toEqual(['j1']);
    expect(page.root.textContent).toContain('No hay impresiones pendientes');
  });

  it('lo que no salió se imprime y pasa a espera', async () => {
    const fake = new FakeQueue([job()]);
    const page = await render(PrintQueuePage, fake);
    expect(page.root.textContent).toContain('No salió');
    await page.click('Imprimir');
    expect(fake.retried).toEqual(['j1']);
    expect(page.root.textContent).toContain('En espera');
    expect(page.buttons()).toEqual([]);
  });

  it('descartar pide confirmación y aclara que la venta queda', async () => {
    const fake = new FakeQueue([job()]);
    const page = await render(PrintQueuePage, fake);
    await page.click('Descartar');
    expect(fake.dismissed).toEqual([]);
    expect(page.root.textContent).toContain('La venta queda registrada');
    await page.click('Conservar');
    await page.click('Descartar');
    await page.click('Sí, no imprimirlo');
    expect(fake.dismissed).toEqual(['j1']);
  });

  it('si la impresora ya no existe, solo se puede descartar', async () => {
    const fake = new FakeQueue([
      job({ printerId: 'quitada', errorKind: 'invalid' }),
    ]);
    const page = await render(PrintQueuePage, fake);
    expect(page.root.textContent).toContain('ya no está configurada');
    expect(page.buttons()).toEqual(['Descartar']);
  });

  it('si la base falla, avisa y no pierde la lista', async () => {
    const fake = new FakeQueue([job()]);
    const page = await render(PrintQueuePage, fake);
    fake.down = true;
    await page.click('Imprimir');
    expect(page.root.querySelector('[role="alert"]')?.textContent).toContain(
      'No se pudo guardar',
    );
    expect(page.root.textContent).toContain('POS-128');
  });

  it.each<[string, PrintJobInfo[], string | null]>([
    ['nada pendiente', [], null],
    [
      'un tropiezo corto',
      [job({ status: 'PENDING', errorKind: 'offline', attempts: 2 })],
      null,
    ],
    [
      'varios intentos',
      [job({ status: 'PENDING', errorKind: 'offline', attempts: 3 })],
      'La impresora Mostrador no responde',
    ],
    ['uno fallido', [job()], '1 tiquete por revisar'],
    ['dos fallidos', [job(), job({ id: 'j2' })], '2 tiquetes por revisar'],
  ])('el aviso con %s', async (_, jobs, expected) => {
    const { root } = await render(PrintQueueIndicator, new FakeQueue(jobs));
    const status = root.querySelector('[role="status"]');
    if (expected === null) expect(status).toBeNull();
    else {
      expect(status?.textContent).toContain(expected);
      expect(status?.querySelector('a')?.getAttribute('href')).toBe(
        '/impresion',
      );
    }
  });

  it('el aviso aparece solo, sin recargar', async () => {
    const fake = new FakeQueue([]);
    const { root, settle } = await render(PrintQueueIndicator, fake);
    expect(root.querySelector('[role="status"]')).toBeNull();
    fake.jobs = [job()];
    vi.advanceTimersByTime(PRINT_QUEUE_POLL_MS);
    await settle();
    expect(root.querySelector('[role="status"]')).not.toBeNull();
  });
});
