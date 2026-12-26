import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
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
      providers: [
        provideRouter(appRoutes),
        provideSidebarMenu(ADMIN_MENU),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    }).compileComponents();
  });

  /** Espera a que el guard pida el refresh del arranque. */
  async function refreshRequest() {
    const http = TestBed.inject(HttpTestingController);
    for (let i = 0; i < 50; i++) {
      const [req] = http.match('/api/auth/refresh');
      if (req) return req;
      await new Promise((r) => setTimeout(r, 0));
    }
    return http.expectOne('/api/auth/refresh');
  }

  /** Responde el refresh del arranque con una sesión vigente. */
  async function signedIn(): Promise<void> {
    (await refreshRequest()).flush({
      status: 'signed-in',
      user: { name: 'Ana Pérez', email: 'ana@tiendadelsol.co' },
      tenant: { id: 't1', name: 'Tienda del Sol', suspended: false },
      accessToken: 'jwt',
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    });
  }

  afterEach(() => vi.unstubAllGlobals());

  it('crea el shell con su router-outlet', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('router-outlet'),
    ).not.toBeNull();
  });

  it('el inicio usa el layout de TailAdmin con el menú y el botón de modo oscuro / claro', async () => {
    const harness = await RouterTestingHarness.create();
    const navigation = harness.navigateByUrl('/');
    await signedIn();
    await navigation;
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

  it('sin sesión, el inicio manda a ingresar', async () => {
    const harness = await RouterTestingHarness.create();
    const navigation = harness.navigateByUrl('/');
    (await refreshRequest()).flush(
      { code: 'INVALID_SESSION' },
      { status: 401, statusText: 'No' },
    );
    await navigation;
    expect(TestBed.inject(Router).url).toBe('/ingresar');
  });

  it('una ruta desconocida muestra la página 404', async () => {
    const harness = await RouterTestingHarness.create('/no-existe');
    expect(
      harness.routeNativeElement?.querySelector('ta-error-404, h1')
        ?.textContent,
    ).toContain('Página no encontrada');
  });
});
