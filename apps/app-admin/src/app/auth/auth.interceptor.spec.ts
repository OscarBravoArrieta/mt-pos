import {
  HttpClient,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { authInterceptor } from './auth.interceptor';
import { AuthService } from './auth.service';
import { safeReturnUrl } from './auth.guard';

describe('authInterceptor', () => {
  let token: string | null;
  let refresh: () => Promise<unknown>;
  let http: HttpClient;
  let backend: HttpTestingController;

  beforeEach(() => {
    token = 'jwt-1';
    refresh = async () => {
      token = 'jwt-2';
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        {
          provide: AuthService,
          useValue: {
            accessToken: () => token,
            refresh: () => refresh(),
            clear: () => {
              token = null;
            },
            signInPath: '/ingresar',
          },
        },
      ],
    });
    http = TestBed.inject(HttpClient);
    backend = TestBed.inject(HttpTestingController);
  });

  afterEach(() => backend.verify());

  it('pone el Bearer en el API, pero no en /api/auth ni fuera del API', async () => {
    void firstValueFrom(http.post('/api/graphql', {}));
    void firstValueFrom(http.post('/api/auth/refresh', {}));
    void firstValueFrom(http.get('/assets/x.json'));
    expect(
      backend.expectOne('/api/graphql').request.headers.get('Authorization'),
    ).toBe('Bearer jwt-1');
    expect(
      backend
        .expectOne('/api/auth/refresh')
        .request.headers.has('Authorization'),
    ).toBe(false);
    expect(
      backend.expectOne('/assets/x.json').request.headers.has('Authorization'),
    ).toBe(false);
  });

  it('ante un 401 refresca una vez y repite con el token nuevo', async () => {
    const result = firstValueFrom(http.post('/api/graphql', {}));
    backend
      .expectOne('/api/graphql')
      .flush({}, { status: 401, statusText: 'No' });
    await new Promise((r) => setTimeout(r, 0));
    const retry = backend.expectOne('/api/graphql');
    expect(retry.request.headers.get('Authorization')).toBe('Bearer jwt-2');
    retry.flush({ data: 1 });
    await expect(result).resolves.toEqual({ data: 1 });
  });

  it('si el refresh falla, manda a ingresar', async () => {
    refresh = async () => {
      throw new Error('sin sesión');
    };
    const navigate = vi
      .spyOn(TestBed.inject(Router), 'navigateByUrl')
      .mockResolvedValue(true);
    const result = firstValueFrom(http.post('/api/graphql', {}));
    backend
      .expectOne('/api/graphql')
      .flush({}, { status: 401, statusText: 'No' });
    await expect(result).rejects.toThrow('sin sesión');
    expect(navigate).toHaveBeenCalledWith('/ingresar');
    expect(token).toBeNull();
  });
});

describe('safeReturnUrl', () => {
  it('solo acepta rutas internas', () => {
    expect(safeReturnUrl('/ventas?x=1')).toBe('/ventas?x=1');
    expect(safeReturnUrl('//evil.co')).toBe('/');
    expect(safeReturnUrl('https://evil.co')).toBe('/');
    expect(safeReturnUrl(null)).toBe('/');
  });
});
