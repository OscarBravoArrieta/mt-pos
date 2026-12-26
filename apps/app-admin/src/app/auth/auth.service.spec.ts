import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { AuthSession } from '@mt-pos/shared-contracts';
import { AuthFailure, AuthService, REFRESH_RETRY_MS } from './auth.service';

const USER = { name: 'Ana Pérez', email: 'ana@tiendadelsol.co' };
const TENANT = { id: 't1', name: 'Tienda del Sol', suspended: false };

function signedIn(token = 'jwt-1', minutes = 15): AuthSession {
  return {
    status: 'signed-in',
    user: USER,
    tenant: TENANT,
    accessToken: token,
    expiresAt: new Date(Date.now() + minutes * 60_000).toISOString(),
  };
}

describe('AuthService', () => {
  let auth: AuthService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
    auth = TestBed.inject(AuthService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    vi.useRealTimers();
    auth.clear();
    http.verify();
  });

  it('login guarda el token solo en memoria y envía la cookie', async () => {
    const pending = auth.login({
      email: 'ana@tiendadelsol.co',
      password: 'tienda-del-sol-2026',
      keepLoggedIn: true,
    });
    const req = http.expectOne('/api/auth/login');
    expect(req.request.method).toBe('POST');
    expect(req.request.withCredentials).toBe(true);
    expect(req.request.body).toMatchObject({ keepLoggedIn: true });
    req.flush(signedIn());
    await pending;
    expect(auth.accessToken()).toBe('jwt-1');
    expect(auth.user()).toEqual(USER);
    expect(auth.tenant()).toEqual(TENANT);
    expect(JSON.stringify(localStorage)).not.toContain('jwt-1');
    expect(JSON.stringify(sessionStorage)).not.toContain('jwt-1');
  });

  it('traduce el { code } del servidor; sin respuesta útil es NETWORK', async () => {
    const bad = auth.login({
      email: 'a@b.co',
      password: 'x',
      keepLoggedIn: false,
    });
    http
      .expectOne('/api/auth/login')
      .flush(
        { code: 'INVALID_CREDENTIALS' },
        { status: 401, statusText: 'No' },
      );
    await expect(bad).rejects.toEqual(new AuthFailure('INVALID_CREDENTIALS'));

    const down = auth.login({
      email: 'a@b.co',
      password: 'x',
      keepLoggedIn: false,
    });
    http.expectOne('/api/auth/login').error(new ProgressEvent('error'));
    await expect(down).rejects.toMatchObject({ code: 'NETWORK' });
  });

  it('con varios comercios queda en choose-tenant, sin token, hasta elegir', async () => {
    const pending = auth.login({
      email: 'a@b.co',
      password: 'x',
      keepLoggedIn: false,
    });
    http.expectOne('/api/auth/login').flush({
      status: 'choose-tenant',
      user: USER,
      tenants: [TENANT, { id: 't2', name: 'Otra', suspended: true }],
    });
    await pending;
    expect(auth.accessToken()).toBeNull();
    expect(auth.tenants()).toHaveLength(2);
    const chosen = auth.selectTenant('t2');
    const req = http.expectOne('/api/auth/select-tenant');
    expect(req.request.body).toEqual({ tenantId: 't2' });
    req.flush(signedIn('jwt-t2'));
    await chosen;
    expect(auth.accessToken()).toBe('jwt-t2');
  });

  it('restore recupera la sesión con la cookie una sola vez y sin reintentar', async () => {
    const first = auth.restore();
    const second = auth.restore();
    http
      .expectOne('/api/auth/refresh')
      .flush({ code: 'INVALID_SESSION' }, { status: 401, statusText: 'No' });
    await expect(first).resolves.toBeNull();
    await expect(second).resolves.toBeNull();
    http.expectNone('/api/auth/refresh');
  });

  it('refresca solo un minuto antes de que venza el token', async () => {
    vi.useFakeTimers();
    const pending = auth.login({
      email: 'a@b.co',
      password: 'x',
      keepLoggedIn: false,
    });
    http.expectOne('/api/auth/login').flush(signedIn('jwt-1', 15));
    await pending;
    vi.advanceTimersByTime(13 * 60_000);
    http.expectNone('/api/auth/refresh');
    vi.advanceTimersByTime(60_000 + 1);
    // El refresh del temporizador está en curso: `refresh()` lo comparte.
    const inFlight = auth.refresh();
    http.expectOne('/api/auth/refresh').flush(signedIn('jwt-2'));
    await inFlight;
    expect(auth.accessToken()).toBe('jwt-2');
  });

  it('si otra pestaña rotó la cookie, reintenta una vez; llamadas simultáneas comparten petición', async () => {
    const a = auth.refresh();
    const b = auth.refresh();
    http
      .expectOne('/api/auth/refresh')
      .flush({ code: 'INVALID_SESSION' }, { status: 401, statusText: 'No' });
    await new Promise((r) => setTimeout(r, REFRESH_RETRY_MS + 50));
    http.expectOne('/api/auth/refresh').flush(signedIn('jwt-3'));
    await expect(a).resolves.toMatchObject({ accessToken: 'jwt-3' });
    await expect(b).resolves.toMatchObject({ accessToken: 'jwt-3' });
  });

  it('si el reintento también falla, la sesión se borra', async () => {
    const pending = auth.login({
      email: 'a@b.co',
      password: 'x',
      keepLoggedIn: false,
    });
    http.expectOne('/api/auth/login').flush(signedIn());
    await pending;
    const refresh = auth.refresh();
    http
      .expectOne('/api/auth/refresh')
      .flush({ code: 'INVALID_SESSION' }, { status: 401, statusText: 'No' });
    await new Promise((r) => setTimeout(r, REFRESH_RETRY_MS + 50));
    http
      .expectOne('/api/auth/refresh')
      .flush({ code: 'INVALID_SESSION' }, { status: 401, statusText: 'No' });
    await expect(refresh).rejects.toMatchObject({ code: 'INVALID_SESSION' });
    expect(auth.session()).toBeNull();
  });

  it('logout limpia la sesión aunque no haya red', async () => {
    const pending = auth.login({
      email: 'a@b.co',
      password: 'x',
      keepLoggedIn: false,
    });
    http.expectOne('/api/auth/login').flush(signedIn());
    await pending;
    const out = auth.logout();
    http.expectOne('/api/auth/logout').error(new ProgressEvent('error'));
    await out;
    expect(auth.accessToken()).toBeNull();
    expect(auth.user()).toBeNull();
  });
});
