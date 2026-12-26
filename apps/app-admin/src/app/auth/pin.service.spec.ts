import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { PinFailure, PinService } from './pin.service';

describe('PinService', () => {
  let http: HttpTestingController;
  let pins: PinService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    pins = TestBed.inject(PinService);
  });

  afterEach(() => http.verify());

  it('envía el PIN y la contraseña como variables de setMyPin', async () => {
    const done = pins.setMyPin('482913', 'tienda-del-sol-2026');
    const req = http.expectOne('/api/graphql');
    expect(req.request.body.query).toContain('setMyPin');
    expect(req.request.body.variables).toEqual({
      pin: '482913',
      password: 'tienda-del-sol-2026',
    });
    req.flush({ data: { setMyPin: true } });
    await expect(done).resolves.toBeUndefined();
  });

  it('entrega el código del servidor', async () => {
    const done = pins.setMyPin('482913', 'otra');
    http.expectOne('/api/graphql').flush({
      data: null,
      errors: [{ extensions: { code: 'INVALID_CREDENTIALS' } }],
    });
    await expect(done).rejects.toEqual(new PinFailure('INVALID_CREDENTIALS'));
  });

  it('sin respuesta del servidor es NETWORK', async () => {
    const done = pins.setMyPin('482913', 'x');
    http
      .expectOne('/api/graphql')
      .error(new ProgressEvent('error'), { status: 0 });
    const error = await done.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PinFailure);
    expect((error as PinFailure).code).toBe('NETWORK');
  });
});
