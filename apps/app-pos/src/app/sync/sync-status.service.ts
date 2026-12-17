import {
  computed,
  DestroyRef,
  DOCUMENT,
  inject,
  Injectable,
  InjectionToken,
  signal,
} from '@angular/core';
import {
  PairingResult,
  SYNC_BRIDGE_KEY,
  SyncBridge,
  SyncStatus,
} from '@mt-pos/pos-sync';

/**
 * Puente de sync que dejan en `window` el preload de Electron o, en Android,
 * `libs/pos/mobile-runtime`. En el navegador no existe y vale `null`.
 */
export const SYNC_BRIDGE = new InjectionToken<SyncBridge | null>(
  'SYNC_BRIDGE',
  {
    providedIn: 'root',
    factory: () => {
      const view = inject(DOCUMENT).defaultView as
        (Window & { [SYNC_BRIDGE_KEY]?: SyncBridge }) | null;
      return view?.[SYNC_BRIDGE_KEY] ?? null;
    },
  },
);

/** Cada cuánto se consulta el estado al proceso principal. */
export const SYNC_STATUS_POLL_MS = 5_000;

/**
 * Estado de sincronización de la caja para la interfaz. Solo lee: el ciclo de
 * sync corre en el proceso principal y nunca depende de esta pantalla.
 */
@Injectable({ providedIn: 'root' })
export class SyncStatusService {
  private readonly bridge = inject(SYNC_BRIDGE);
  private readonly current = signal<SyncStatus | null>(null);
  private timer: ReturnType<typeof setInterval> | null = null;

  /** `false` fuera de la caja de escritorio. */
  readonly available = this.bridge !== null;
  readonly status = this.current.asReadonly();
  readonly needsPairing = computed(() => {
    const problem = this.current()?.problem;
    return (
      problem === 'not-paired' ||
      problem === 'pairing-required' ||
      problem === 'credential-unreadable'
    );
  });

  constructor() {
    if (!this.bridge) return;
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), SYNC_STATUS_POLL_MS);
    inject(DestroyRef).onDestroy(() => {
      if (this.timer) clearInterval(this.timer);
    });
  }

  async refresh(): Promise<void> {
    if (!this.bridge) return;
    try {
      this.current.set(await this.bridge.status());
    } catch {
      // Si el proceso principal no responde, se conserva el último estado.
    }
  }

  async pair(code: string): Promise<PairingResult> {
    if (!this.bridge) return { ok: false, failure: 'UNAVAILABLE' };
    const result = await this.bridge.pair(code);
    await this.refresh();
    return result;
  }
}
