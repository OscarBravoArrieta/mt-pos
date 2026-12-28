import { TestBed } from '@angular/core/testing';
import {
  GENERIC_80MM,
  type HardwarePort,
  type PrinterAdminPort,
  type PrinterDraft,
  PrinterError,
  type PrinterInfo,
  type PrinterSettings,
} from '@mt-pos/pos-hardware';
import { HARDWARE, PRINTER_ADMIN } from './printer-bridges';
import { PrintersPage } from './printers-page';

/** Proceso principal falso: PIN 482915, una impresora. */
class FakePrinters implements HardwarePort, PrinterAdminPort {
  settings: PrinterSettings[] = [
    {
      id: 'p1',
      name: 'Mostrador',
      profileId: GENERIC_80MM.id,
      connection: { kind: 'network', host: '192.168.1.50', port: 9100 },
      receipt: true,
      opensDrawer: true,
    },
  ];
  readonly printed: string[] = [];
  readonly drawers: string[] = [];
  readonly saved: PrinterDraft[] = [];
  readonly locked: string[] = [];
  expired = false;
  printError: PrinterError | null = null;

  async listPrinters(): Promise<readonly PrinterInfo[]> {
    return this.settings.map(({ id, name, receipt, opensDrawer }) => ({
      id,
      name,
      receipt,
      opensDrawer,
      profile: GENERIC_80MM,
    }));
  }
  async print(id: string) {
    if (this.printError) throw this.printError;
    this.printed.push(id);
  }
  async users() {
    return { ok: true, value: [{ id: 'u1', name: 'Ana' }] } as const;
  }
  async unlock(_userId: string, pin: string) {
    return pin === '482915'
      ? ({
          ok: true,
          value: { session: 's1', printers: this.settings },
        } as const)
      : ({ ok: false, failure: 'WRONG_PIN' } as const);
  }
  async save(_session: string, draft: PrinterDraft) {
    if (this.expired) return { ok: false, failure: 'SESSION_EXPIRED' } as const;
    this.saved.push(draft);
    this.settings = [...this.settings, { ...draft, id: draft.id ?? 'p2' }];
    return { ok: true, value: this.settings } as const;
  }
  async remove(_session: string, id: string) {
    this.settings = this.settings.filter((p) => p.id !== id);
    return { ok: true, value: this.settings } as const;
  }
  async openDrawer(_session: string, id: string) {
    this.drawers.push(id);
    return { ok: true, value: null } as const;
  }
  async lock(session: string) {
    this.locked.push(session);
    return { ok: true, value: null } as const;
  }
}

async function render(fake: FakePrinters | null) {
  TestBed.configureTestingModule({
    imports: [PrintersPage],
    providers: [
      { provide: HARDWARE, useValue: fake },
      { provide: PRINTER_ADMIN, useValue: fake },
    ],
  });
  const fixture = TestBed.createComponent(PrintersPage);
  const root = fixture.nativeElement as HTMLElement;
  const settle = async () => {
    for (let i = 0; i < 8; i++) await fixture.whenStable();
    fixture.detectChanges();
  };
  await settle();
  const button = (name: string) =>
    [...root.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === name,
    );
  const click = async (name: string) => {
    const target = button(name);
    if (!target) throw new Error(`No hay botón «${name}»`);
    target.click();
    await settle();
  };
  const fill = (values: Record<string, string>) => {
    for (const [name, value] of Object.entries(values)) {
      const input = root.querySelector(`[name="${name}"]`) as HTMLInputElement;
      input.value = value;
    }
  };
  const submit = async () => {
    root
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
  };
  const unlock = async (pin = '482915') => {
    fill({ user: 'u1', pin });
    await submit();
  };
  return { fixture, root, button, click, fill, submit, unlock };
}

describe('PrintersPage', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('en el navegador explica que se configura desde la caja', async () => {
    const { root } = await render(null);
    expect(root.textContent).toContain('caja instalada');
    expect(root.querySelector('form')).toBeNull();
  });

  it('sin PIN lista e imprime una prueba, pero no muestra IP ni cambios', async () => {
    const fake = new FakePrinters();
    const page = await render(fake);
    expect(page.root.textContent).toContain('Mostrador');
    expect(page.root.textContent).not.toContain('192.168');
    expect(page.button('Abrir cajón')).toBeUndefined();
    expect(page.button('Quitar')).toBeUndefined();
    await page.click('Imprimir prueba');
    expect(fake.printed).toEqual(['p1']);
    expect(page.root.textContent).toContain('Prueba enviada');
  });

  it('avisa si la prueba pudo haber salido', async () => {
    const fake = new FakePrinters();
    fake.printError = new PrinterError('uncertain', 'x');
    const page = await render(fake);
    await page.click('Imprimir prueba');
    expect(page.root.querySelector('[role="alert"]')?.textContent).toContain(
      'Mire si la prueba salió',
    );
  });

  it('con un PIN errado no entra y borra lo digitado', async () => {
    const page = await render(new FakePrinters());
    await page.unlock('111111');
    expect(page.root.querySelector('[role="alert"]')?.textContent).toContain(
      'PIN no es correcto',
    );
    expect(
      (page.root.querySelector('[name="pin"]') as HTMLInputElement).value,
    ).toBe('');
    expect(page.button('Agregar impresora')).toBeUndefined();
  });

  it('con PIN agrega una impresora de red', async () => {
    const fake = new FakePrinters();
    const page = await render(fake);
    await page.unlock();
    expect(page.root.textContent).toContain('192.168.1.50:9100');
    await page.click('Agregar impresora');
    page.fill({ name: 'Bodega', host: '10.0.0.8', port: '9101' });
    await page.submit();
    expect(fake.saved).toEqual([
      {
        name: 'Bodega',
        profileId: 'generic-80mm',
        connection: { kind: 'network', host: '10.0.0.8', port: 9101 },
        receipt: false,
        opensDrawer: false,
      },
    ]);
    expect(page.root.textContent).toContain('Impresora guardada');
    expect(page.root.textContent).toContain('Bodega');
  });

  it('al editar carga los datos y conserva el id', async () => {
    const fake = new FakePrinters();
    const page = await render(fake);
    await page.unlock();
    await page.click('Editar');
    page.fill({ host: '192.168.1.60' });
    await page.submit();
    expect(fake.saved[0]).toMatchObject({
      id: 'p1',
      name: 'Mostrador',
      connection: { host: '192.168.1.60', port: 9100 },
      receipt: true,
      opensDrawer: true,
    });
  });

  it('quitar pide confirmación; el cajón de prueba se abre con PIN', async () => {
    const fake = new FakePrinters();
    const page = await render(fake);
    await page.unlock();
    await page.click('Abrir cajón');
    expect(fake.drawers).toEqual(['p1']);
    await page.click('Quitar');
    expect(fake.settings).toHaveLength(1);
    await page.click('Sí, quitarla');
    expect(fake.settings).toHaveLength(0);
    expect(page.root.textContent).toContain('no tiene impresoras');
  });

  it('si la sesión venció, vuelve a pedir el PIN y oculta las IP', async () => {
    const fake = new FakePrinters();
    const page = await render(fake);
    await page.unlock();
    await page.click('Agregar impresora');
    fake.expired = true;
    page.fill({ name: 'Bodega', host: '10.0.0.8' });
    await page.submit();
    expect(page.root.querySelector('[name="pin"]')).not.toBeNull();
    expect(page.root.textContent).toContain('Ingrese el PIN otra vez');
    expect(page.root.textContent).not.toContain('192.168');
  });

  it('al salir de la pantalla cierra la sesión', async () => {
    const fake = new FakePrinters();
    const page = await render(fake);
    await page.unlock();
    page.fixture.destroy();
    expect(fake.locked).toEqual(['s1']);
  });
});
