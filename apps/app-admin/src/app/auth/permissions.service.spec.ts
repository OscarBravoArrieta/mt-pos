import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { canOn } from '@mt-pos/shared-authz';
import { AuthService } from './auth.service';
import {
  PERMISSIONS_RETRY_DELAYS_MS,
  PermissionsService,
  requirePermission,
} from './permissions.service';

const ANA = '0193a5c2-9d3a-7e5c-9f4b-6a7b8c9d0e1f';

const CAJERO_RULES = [
  {
    action: ['create'],
    subject: ['Sale'],
    conditions: JSON.stringify({ cashierId: ANA }),
    inverted: false,
  },
  { action: ['read'], subject: ['Product'], conditions: null, inverted: false },
];

describe('PermissionsService', () => {
  const token = signal<string | null>(null);
  let http: HttpTestingController;
  let permissions: PermissionsService;

  beforeEach(() => {
    token.set(null);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: AuthService, useValue: { accessToken: () => token() } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    permissions = TestBed.inject(PermissionsService);
  });

  afterEach(() => {
    http.verify();
    vi.useRealTimers();
  });

  async function respond(rules: unknown) {
    const ready = permissions.ready();
    const req = http.expectOne('/api/graphql');
    expect(req.request.body.query).toContain('me');
    req.flush({ data: { me: { rules } } });
    await ready;
  }

  it('sin sesión nada está permitido y no pregunta al servidor', async () => {
    await permissions.ready();
    expect(permissions.can('read', 'Product')).toBe(false);
  });

  it('carga las reglas de me con el token y respeta las condiciones', async () => {
    token.set('jwt-1');
    await respond(CAJERO_RULES);
    expect(permissions.can('read', 'Product')).toBe(true);
    expect(permissions.can('void', 'Sale')).toBe(false);
    const ability = permissions.ability();
    expect(canOn(ability, 'create', 'Sale', { cashierId: ANA })).toBe(true);
    expect(canOn(ability, 'create', 'Sale', { cashierId: 'otro' })).toBe(false);
  });

  it('recarga con cada token nuevo y limpia al cerrar sesión', async () => {
    token.set('jwt-1');
    await respond(CAJERO_RULES);
    token.set('jwt-2');
    await respond([
      {
        action: ['manage'],
        subject: ['all'],
        conditions: null,
        inverted: false,
      },
    ]);
    expect(permissions.can('delete', 'Role')).toBe(true);
    token.set(null);
    await permissions.ready();
    expect(permissions.can('delete', 'Role')).toBe(false);
  });

  it('reglas que no se entienden o un error del servidor: sin permisos', async () => {
    token.set('jwt-1');
    await respond([
      { action: ['hack'], subject: ['all'], conditions: null, inverted: false },
    ]);
    expect(permissions.can('read', 'Product')).toBe(false);
    token.set('jwt-2');
    const ready = permissions.ready();
    http
      .expectOne('/api/graphql')
      .flush({}, { status: 500, statusText: 'Error' });
    await ready;
    expect(permissions.can('read', 'Product')).toBe(false);
  });

  it('reglas que no se entienden no se reintentan', async () => {
    token.set('jwt-1');
    await respond([
      { action: ['hack'], subject: ['all'], conditions: null, inverted: false },
    ]);
    await permissions.ready();
    http.expectNone('/api/graphql');
  });

  it('una falla de red no deja sin permisos: reintenta solo y en el próximo ready()', async () => {
    vi.useFakeTimers();
    token.set('jwt-1');
    const first = permissions.ready();
    http.expectOne('/api/graphql').error(new ProgressEvent('error'));
    await first;
    expect(permissions.can('read', 'Product')).toBe(false);
    // Un guard que pregunta de nuevo no se queda con la falla.
    await respond(CAJERO_RULES);
    expect(permissions.can('read', 'Product')).toBe(true);
    // Ya cargó: no vuelve a preguntar ni deja reintentos pendientes.
    await permissions.ready();
    await vi.advanceTimersByTimeAsync(60_000);
    http.expectNone('/api/graphql');
  });

  it('reintenta con espera creciente y se detiene al agotar las esperas', async () => {
    vi.useFakeTimers();
    token.set('jwt-1');
    const first = permissions.ready();
    http
      .expectOne('/api/graphql')
      .flush({}, { status: 503, statusText: 'Unavailable' });
    await first;
    for (const delay of PERMISSIONS_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      http.expectNone('/api/graphql');
      await vi.advanceTimersByTimeAsync(1);
      http
        .expectOne('/api/graphql')
        .flush({}, { status: 503, statusText: 'Unavailable' });
      await vi.advanceTimersByTimeAsync(0);
    }
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    http.expectNone('/api/graphql');
    // Agotadas las esperas, el próximo ready() vuelve a preguntar.
    await respond(CAJERO_RULES);
    expect(permissions.can('read', 'Product')).toBe(true);
  });

  it('errors de GraphQL con HTTP 200 cuentan como falla y se reintenta', async () => {
    vi.useFakeTimers();
    token.set('jwt-1');
    const first = permissions.ready();
    http.expectOne('/api/graphql').flush({
      errors: [{ message: 'Internal server error' }],
      data: null,
    });
    await first;
    expect(permissions.can('read', 'Product')).toBe(false);
    await vi.advanceTimersByTimeAsync(PERMISSIONS_RETRY_DELAYS_MS[0]);
    http
      .expectOne('/api/graphql')
      .flush({ data: { me: { rules: CAJERO_RULES } } });
    await vi.advanceTimersByTimeAsync(0);
    expect(permissions.can('read', 'Product')).toBe(true);
  });

  it('el reintento de un token viejo no pisa al token nuevo', async () => {
    vi.useFakeTimers();
    token.set('jwt-1');
    const first = permissions.ready();
    http.expectOne('/api/graphql').error(new ProgressEvent('error'));
    await first;
    token.set('jwt-2');
    await respond(CAJERO_RULES);
    await vi.advanceTimersByTimeAsync(60_000);
    http.expectNone('/api/graphql');
    expect(permissions.can('read', 'Product')).toBe(true);
  });

  it('requirePermission deja pasar o manda al inicio', async () => {
    token.set('jwt-1');
    const guard = (action: 'read' | 'void') =>
      TestBed.runInInjectionContext(() =>
        requirePermission(action, action === 'read' ? 'Product' : 'Sale')(
          {} as never,
          {} as never,
        ),
      ) as Promise<unknown>;
    const allowed = guard('read');
    http
      .expectOne('/api/graphql')
      .flush({ data: { me: { rules: CAJERO_RULES } } });
    await expect(allowed).resolves.toBe(true);
    const denied = await guard('void');
    expect(String(denied)).toBe(String(TestBed.inject(Router).parseUrl('/')));
  });
});
