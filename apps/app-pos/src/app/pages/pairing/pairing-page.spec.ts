import { TestBed } from '@angular/core/testing';
import { SYNC_BRIDGE } from '../../sync/sync-status.service';
import { FakeSyncBridge, syncStatus } from '../../sync/testing';
import { PairingPage } from './pairing-page';

async function render(bridge: FakeSyncBridge | null) {
  TestBed.configureTestingModule({
    imports: [PairingPage],
    providers: [{ provide: SYNC_BRIDGE, useValue: bridge }],
  });
  const fixture = TestBed.createComponent(PairingPage);
  await fixture.whenStable();
  return fixture;
}

async function submit(
  fixture: Awaited<ReturnType<typeof render>>,
  code: string,
): Promise<HTMLElement> {
  const root = fixture.nativeElement as HTMLElement;
  const input = root.querySelector('input') as HTMLInputElement;
  input.value = code;
  input.dispatchEvent(new Event('input'));
  (root.querySelector('form') as HTMLFormElement).dispatchEvent(
    new Event('submit', { cancelable: true }),
  );
  // El canje pasa por varias promesas encadenadas antes de pintar.
  for (let i = 0; i < 5; i++) await fixture.whenStable();
  fixture.detectChanges();
  return root;
}

describe('PairingPage', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('en el navegador explica que se empareja desde la caja instalada', async () => {
    const fixture = await render(null);
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('form')).toBeNull();
    expect(root.textContent).toContain('caja instalada');
  });

  it('normaliza el código, empareja y muestra la terminal', async () => {
    const bridge = new FakeSyncBridge();
    bridge.current = syncStatus({ paired: false, problem: 'not-paired' });
    const fixture = await render(bridge);

    const root = await submit(fixture, ' abcd 2345 ');

    expect(bridge.pairedCodes).toEqual(['ABCD-2345']);
    expect(root.querySelector('form')).toBeNull();
    expect(root.textContent).toContain('Caja emparejada. Terminal T-1.');
  });

  it('rechaza un formato inválido sin llamar al proceso principal', async () => {
    const bridge = new FakeSyncBridge();
    const fixture = await render(bridge);

    const root = await submit(fixture, 'ABC-12');

    expect(bridge.pairedCodes).toEqual([]);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain(
      'tiene 8 letras o números',
    );
  });

  it('muestra el error del servidor sin revelar detalles', async () => {
    const bridge = new FakeSyncBridge();
    bridge.pairResult = { ok: false, failure: 'INVALID_CODE' };
    const fixture = await render(bridge);

    const root = await submit(fixture, 'ABCD-2345');

    expect(root.querySelector('[role="alert"]')?.textContent).toContain(
      'no es válido o ya venció',
    );
    expect(root.querySelector('form')).not.toBeNull();
  });
});
