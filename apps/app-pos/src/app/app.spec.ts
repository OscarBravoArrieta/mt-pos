import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { App } from './app';
import { appRoutes } from './app.routes';
import { SYNC_BRIDGE } from './sync/sync-status.service';
import { FakeSyncBridge, syncStatus } from './sync/testing';

async function render(bridge: FakeSyncBridge | null) {
  await TestBed.configureTestingModule({
    imports: [App],
    providers: [
      provideRouter(appRoutes),
      { provide: SYNC_BRIDGE, useValue: bridge },
    ],
  }).compileComponents();
  const fixture = TestBed.createComponent(App);
  for (let i = 0; i < 3; i++) {
    await fixture.whenStable();
    fixture.detectChanges();
  }
  return fixture;
}

describe('App', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('crea el shell con su router-outlet', async () => {
    const fixture = await render(null);
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('router-outlet')).not.toBeNull();
  });

  it('incluye el botón de modo oscuro / claro', async () => {
    const fixture = await render(null);
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('ui-theme-toggle button')).not.toBeNull();
  });

  it('lleva a la pantalla de emparejamiento si la caja nunca se emparejó', async () => {
    const bridge = new FakeSyncBridge();
    bridge.current = syncStatus({
      paired: false,
      terminalId: null,
      problem: 'not-paired',
    });
    const fixture = await render(bridge);

    expect(TestBed.inject(Router).url).toBe('/emparejar');
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('pos-pairing-page')).not.toBeNull();
  });

  it('si el servidor rechazó la caja, avisa sin sacarla de la pantalla', async () => {
    const bridge = new FakeSyncBridge();
    bridge.current = syncStatus({ problem: 'pairing-required', pending: 4 });
    const fixture = await render(bridge);

    expect(TestBed.inject(Router).url).toBe('/');
    const status = (fixture.nativeElement as HTMLElement).querySelector(
      'pos-sync-indicator [role="status"]',
    );
    expect(status?.textContent).toContain('Emparéjela de nuevo');
    expect(status?.querySelector('a')?.getAttribute('href')).toBe('/emparejar');
  });

  it('si este equipo no puede leer la credencial, lo dice sin culpar al servidor', async () => {
    const bridge = new FakeSyncBridge();
    bridge.current = syncStatus({
      paired: false,
      terminalId: null,
      problem: 'credential-unreadable',
    });
    const fixture = await render(bridge);

    const status = (fixture.nativeElement as HTMLElement).querySelector(
      'pos-sync-indicator [role="status"]',
    );
    expect(status?.textContent).toContain('no puede leer la credencial');
    expect(status?.textContent).not.toContain('servidor');
    expect(status?.querySelector('a')?.getAttribute('href')).toBe('/emparejar');
  });

  it('credencial ocupada por un momento: avisa que se reintentará, sin pedir soporte ni emparejar', async () => {
    const bridge = new FakeSyncBridge();
    bridge.current = syncStatus({
      paired: false,
      terminalId: null,
      problem: 'credential-busy',
    });
    const fixture = await render(bridge);

    const status = (fixture.nativeElement as HTMLElement).querySelector(
      'pos-sync-indicator [role="status"]',
    );
    expect(status?.textContent).toContain('Se reintentará sola');
    expect(status?.textContent).not.toContain('soporte');
    expect(status?.querySelector('a')).toBeNull();
  });

  it('credencial ocupada por minutos: pide revisar el antivirus, sin enlace a emparejar', async () => {
    const bridge = new FakeSyncBridge();
    bridge.current = syncStatus({
      paired: false,
      terminalId: null,
      problem: 'credential-blocked',
    });
    const fixture = await render(bridge);

    const status = (fixture.nativeElement as HTMLElement).querySelector(
      'pos-sync-indicator [role="status"]',
    );
    expect(status?.textContent).toContain('Revise el antivirus');
    expect(status?.querySelector('a')).toBeNull();
  });

  it('recién emparejada avisa que descarga sus datos', async () => {
    const bridge = new FakeSyncBridge();
    bridge.current = syncStatus({ enrolled: false, ready: false });
    const fixture = await render(bridge);
    const status = (fixture.nativeElement as HTMLElement).querySelector(
      'pos-sync-indicator [role="status"]',
    );
    expect(status?.textContent).toContain('Descargando sus datos');
  });

  it.each(['offline', 'server', 'auth', 'suspended'] as const)(
    'sin la primera descarga, «%s» no tapa que la caja aún no puede vender',
    async (problem) => {
      const bridge = new FakeSyncBridge();
      bridge.current = syncStatus({ ready: false, problem });
      const fixture = await render(bridge);
      const status = (fixture.nativeElement as HTMLElement).querySelector(
        'pos-sync-indicator [role="status"]',
      );
      expect(status?.textContent).toContain('no puede vender todavía');
      expect(status?.textContent).not.toContain('sigue vendiendo');
    },
  );

  it('enrolada sin terminar la primera descarga sigue avisando que descarga', async () => {
    const bridge = new FakeSyncBridge();
    bridge.current = syncStatus({ enrolled: true, ready: false });
    const fixture = await render(bridge);
    const status = (fixture.nativeElement as HTMLElement).querySelector(
      'pos-sync-indicator [role="status"]',
    );
    expect(status?.textContent).toContain('Descargando sus datos');
  });

  it('con la caja al día no muestra avisos', async () => {
    const fixture = await render(new FakeSyncBridge());
    const compiled = fixture.nativeElement as HTMLElement;
    expect(
      compiled.querySelector('pos-sync-indicator [role="status"]'),
    ).toBeNull();
  });
});
