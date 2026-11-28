import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { provideSidebarMenu } from '@mt-pos/shared-tailadmin';
import { App } from './app';
import { ADMIN_MENU } from './app.menu';
import { appRoutes } from './app.routes';

describe('App', () => {
  beforeEach(async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false }) as MediaQueryList),
    );
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter(appRoutes), provideSidebarMenu(ADMIN_MENU)],
    }).compileComponents();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('crea el shell con su router-outlet', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('router-outlet'),
    ).not.toBeNull();
  });

  it('el inicio usa el layout de TailAdmin con el menú y el botón de modo oscuro / claro', async () => {
    const harness = await RouterTestingHarness.create('/');
    const root =
      harness.routeNativeElement?.ownerDocument.body ?? document.body;
    expect(root.querySelector('ta-sidebar')).not.toBeNull();
    expect(
      root.querySelector('ta-header ui-theme-toggle button'),
    ).not.toBeNull();
    expect(
      root.querySelector('ta-sidebar .menu-item-text')?.textContent?.trim(),
    ).toBe('Inicio');
  });

  it('una ruta desconocida muestra la página 404', async () => {
    const harness = await RouterTestingHarness.create('/no-existe');
    expect(
      harness.routeNativeElement?.querySelector('ta-error-404, h1')
        ?.textContent,
    ).toContain('Página no encontrada');
  });
});
