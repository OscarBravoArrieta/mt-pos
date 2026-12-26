import { TestBed } from '@angular/core/testing';
import { SYNC_BRIDGE, SyncStatusService } from './sync-status.service';
import { FakeSyncBridge, syncStatus } from './testing';

describe('SyncStatusService', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('sin puente (navegador) no está disponible y no empareja', async () => {
    TestBed.configureTestingModule({
      providers: [{ provide: SYNC_BRIDGE, useValue: null }],
    });
    const service = TestBed.inject(SyncStatusService);

    expect(service.available).toBe(false);
    expect(service.status()).toBeNull();
    await expect(service.pair('ABCD-2345')).resolves.toEqual({
      ok: false,
      failure: 'UNAVAILABLE',
    });
  });

  it('lee el estado del proceso principal y detecta el emparejamiento pendiente', async () => {
    const bridge = new FakeSyncBridge();
    bridge.current = syncStatus({
      paired: false,
      terminalId: null,
      problem: 'not-paired',
    });
    TestBed.configureTestingModule({
      providers: [{ provide: SYNC_BRIDGE, useValue: bridge }],
    });
    const service = TestBed.inject(SyncStatusService);
    await service.refresh();

    expect(service.available).toBe(true);
    expect(service.needsPairing()).toBe(true);

    bridge.current = syncStatus({ problem: 'pairing-required' });
    await service.refresh();
    expect(service.needsPairing()).toBe(true);

    // Credencial ilegible: también se empareja de nuevo.
    bridge.current = syncStatus({ problem: 'credential-unreadable' });
    await service.refresh();
    expect(service.needsPairing()).toBe(true);

    // Archivo ocupado (por un momento o por minutos): emparejar no lo arregla.
    bridge.current = syncStatus({ problem: 'credential-busy' });
    await service.refresh();
    expect(service.needsPairing()).toBe(false);
    bridge.current = syncStatus({ problem: 'credential-blocked' });
    await service.refresh();
    expect(service.needsPairing()).toBe(false);

    bridge.current = syncStatus({ problem: 'offline', pending: 3 });
    await service.refresh();
    expect(service.needsPairing()).toBe(false);
    expect(service.status()?.pending).toBe(3);
  });

  it('conserva el último estado si el proceso principal falla', async () => {
    const bridge = new FakeSyncBridge();
    TestBed.configureTestingModule({
      providers: [{ provide: SYNC_BRIDGE, useValue: bridge }],
    });
    const service = TestBed.inject(SyncStatusService);
    await service.refresh();
    bridge.status = () => Promise.reject(new Error('ipc caído'));

    await service.refresh();

    expect(service.status()?.problem).toBeNull();
  });

  it('al emparejar refresca el estado', async () => {
    const bridge = new FakeSyncBridge();
    bridge.current = syncStatus({ paired: false, problem: 'not-paired' });
    TestBed.configureTestingModule({
      providers: [{ provide: SYNC_BRIDGE, useValue: bridge }],
    });
    const service = TestBed.inject(SyncStatusService);

    const result = await service.pair('ABCD-2345');

    expect(result).toEqual({ ok: true, terminalId: 'T-1' });
    expect(bridge.pairedCodes).toEqual(['ABCD-2345']);
    expect(service.needsPairing()).toBe(false);
  });
});
