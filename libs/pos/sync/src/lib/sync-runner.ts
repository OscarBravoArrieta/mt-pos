/**
 * Ciclo de sync de la caja en el envoltorio nativo (proceso principal de
 * Electron; más adelante, Android). Une la credencial, el token, el latido
 * del reloj y el envío del outbox, y da el estado para la interfaz.
 *
 * Corre aparte de la venta (regla 1): la venta solo escribe en el outbox; el
 * ciclo nunca la bloquea ni la espera.
 *
 * - Cada `intervalMs` (15 s): latido (`checkClock`, sin token) y, si la caja
 *   está emparejada, envío hasta vaciar el outbox. Sin emparejar el latido
 *   sigue (docs/arquitectura.md §5): la venta exige el reloj verificado, y una
 *   caja enrolada puede vender antes de emparejarse; sus eventos esperan.
 * - Si el servidor rechaza la identidad, espera `authBackoffMs` (5 min) antes
 *   de reintentar. Si rechazó el secreto (`DEVICE_AUTH_FAILED`),
 *   `DeviceSession` ya borró la credencial: el estado pide emparejar de nuevo.
 * - `pair(código)` empareja y dispara un ciclo enseguida.
 */
import type { DevicePlatform } from '@mt-pos/shared-contracts';
import {
  type DeviceCredentialStore,
  DeviceSession,
  pairDevice,
} from './device-session';
import { type GraphqlEndpoint, SyncTransportError } from './graphql-client';
import type { LocalDatabase } from './local-database';
import {
  normalizePairingInput,
  type PairingResult,
  type SyncProblem,
  type SyncStatus,
} from './sync-bridge';
import { createGraphqlSyncTransport } from './sync-transport';
import { type PushRoundResult, SyncWorker } from './sync-worker';

export interface SyncRunnerOptions {
  readonly db: LocalDatabase;
  readonly store: DeviceCredentialStore;
  readonly endpoint: GraphqlEndpoint;
  readonly platform: DevicePlatform;
  readonly appVersion: string;
  readonly now?: () => Date;
  /** Entre ciclos normales (15 s por defecto). */
  readonly intervalMs?: number;
  /** Espera tras un rechazo de identidad (5 min por defecto). */
  readonly authBackoffMs?: number;
  /**
   * Temporizador del envoltorio (librería agnóstica: sin `setTimeout`
   * global); en pruebas, uno manual.
   */
  readonly schedule: (run: () => void, ms: number) => { cancel(): void };
}

export class SyncRunner {
  private readonly session: DeviceSession;
  private readonly now: () => Date;
  private readonly intervalMs: number;
  private readonly authBackoffMs: number;
  private readonly schedule: SyncRunnerOptions['schedule'];

  private worker: SyncWorker | null = null;
  private workerTerminal: string | null = null;
  private timer: { cancel(): void } | null = null;
  private running: Promise<void> | null = null;
  private stopped = true;
  private problem: SyncProblem | null = null;
  /** El servidor rechazó el secreto: la caja estuvo emparejada. */
  private rejected = false;

  constructor(private readonly options: SyncRunnerOptions) {
    this.now = options.now ?? (() => new Date());
    this.intervalMs = options.intervalMs ?? 15_000;
    this.authBackoffMs = options.authBackoffMs ?? 5 * 60_000;
    this.schedule = options.schedule;
    this.session = new DeviceSession({
      endpoint: options.endpoint,
      store: options.store,
      appVersion: options.appVersion,
      now: this.now,
    });
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.next(0);
  }

  stop(): void {
    this.stopped = true;
    this.timer?.cancel();
    this.timer = null;
  }

  /** Un ciclo ya (si hay uno en curso, espera ese). */
  runNow(): Promise<void> {
    this.running ??= this.cycle().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  async status(): Promise<SyncStatus> {
    const credential = await this.options.store.load();
    const [counts] = await this.options.db.transaction((tx) =>
      tx.query<{ pending: number; review: number }>(
        `SELECT
           COALESCE(SUM(CASE WHEN status IN ('PENDING', 'SENT') AND needs_review = 0 THEN 1 ELSE 0 END), 0) AS pending,
           COALESCE(SUM(CASE WHEN needs_review = 1 THEN 1 ELSE 0 END), 0) AS review
         FROM outbox`,
        [],
      ),
    );
    const [state] = await this.options.db.transaction((tx) =>
      tx.query<{ last_sync_at: string | null; online: number | null }>(
        'SELECT last_sync_at, online FROM sync_state WHERE id = 1',
        [],
      ),
    );
    const problem =
      credential === null
        ? this.rejected
          ? 'pairing-required'
          : 'not-paired'
        : this.problem;
    return {
      paired: credential !== null,
      terminalId: credential?.deviceId ?? null,
      pending: Number(counts?.pending ?? 0),
      needsReview: Number(counts?.review ?? 0),
      lastSyncAt: state?.last_sync_at ?? null,
      online: state?.online === 1,
      problem,
    };
  }

  /** Empareja con el código de `pair-device` (requiere red). */
  async pair(code: unknown): Promise<PairingResult> {
    const normalized = normalizePairingInput(code);
    if (!normalized) return { ok: false, failure: 'INVALID_FORMAT' };
    try {
      const credential = await pairDevice({
        endpoint: this.options.endpoint,
        store: this.options.store,
        db: this.options.db,
        code: normalized,
        platform: this.options.platform,
        appVersion: this.options.appVersion,
      });
      this.session.invalidate();
      this.rejected = false;
      this.problem = null;
      if (!this.stopped) {
        this.timer?.cancel();
        this.next(0);
      }
      return { ok: true, terminalId: credential.deviceId };
    } catch (error) {
      if (error instanceof SyncTransportError) {
        if (error.kind === 'network') return { ok: false, failure: 'OFFLINE' };
        if (error.kind === 'auth') {
          return { ok: false, failure: 'INVALID_CODE' };
        }
      }
      return { ok: false, failure: 'SERVER' };
    }
  }

  private next(ms: number): void {
    if (this.stopped) return;
    this.timer = this.schedule(() => {
      this.timer = null;
      void this.runNow().then(
        (): void => undefined,
        (): void => undefined,
      );
    }, ms);
  }

  private async cycle(): Promise<void> {
    let wait = this.intervalMs;
    try {
      const credential = await this.options.store.load();
      const worker = this.workerFor(credential?.deviceId ?? null);
      const clock = await worker.checkClock();
      if (!credential) {
        this.problem = this.rejected ? 'pairing-required' : 'not-paired';
        return;
      }
      if (clock === 'offline') {
        this.problem = 'offline';
        return;
      }
      const result = await worker.drain();
      wait = this.afterPush(result);
    } catch {
      // Error inesperado (p. ej. la base): se reintenta en el ciclo normal.
      this.problem = 'server';
    } finally {
      this.next(wait);
    }
  }

  /** Estado y próxima espera según el resultado del envío. */
  private afterPush(result: PushRoundResult): number {
    if (result.authError) {
      if (result.authCode === 'DEVICE_AUTH_FAILED') {
        // DeviceSession ya borró la credencial rechazada.
        this.rejected = true;
        this.problem = 'pairing-required';
      } else if (result.authCode === 'NOT_PAIRED') {
        this.problem = this.rejected ? 'pairing-required' : 'not-paired';
      } else {
        this.problem = 'auth';
        this.session.invalidate();
      }
      return this.authBackoffMs;
    }
    this.problem = result.networkError
      ? 'offline'
      : result.serverError
        ? 'server'
        : null;
    return this.intervalMs;
  }

  /**
   * Worker para la terminal de la credencial (otro si la caja se re-empareja).
   * Sin credencial (`null`) solo se usa para el latido, que no lleva terminal.
   */
  private workerFor(terminal: string | null): SyncWorker {
    if (!this.worker || terminal !== this.workerTerminal) {
      this.worker = new SyncWorker(
        this.options.db,
        createGraphqlSyncTransport({
          ...this.options.endpoint,
          auth: this.session,
        }),
        {
          terminalId: terminal ?? '',
          appVersion: this.options.appVersion,
          now: this.now,
        },
      );
      this.workerTerminal = terminal;
    }
    return this.worker;
  }
}
