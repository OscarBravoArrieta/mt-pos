import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { subject } from '@casl/ability';
import { AuthService } from './auth.service';
import { PermissionsService, requirePermission } from './permissions.service';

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

  afterEach(() => http.verify());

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
    expect(ability.can('create', subject('Sale', { cashierId: ANA }))).toBe(
      true,
    );
    expect(ability.can('create', subject('Sale', { cashierId: 'otro' }))).toBe(
      false,
    );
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
