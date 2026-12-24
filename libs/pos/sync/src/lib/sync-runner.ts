/**
 * Ciclo de sync de la caja en el envoltorio nativo (proceso principal de
 * Electron; más adelante, Android). Une la credencial, el token, el latido
 * del reloj y el envío del outbox, y da el estado para la interfaz.
 *
 * Corre aparte de la venta (regla 1): la venta solo escribe en el outbox; el
 * ciclo nunca la bloquea ni la espera.
 *
 * - Cada `intervalMs` (15 s): latido (`checkClock`, sin token) y, si la caja
 *   está emparejada, envío hasta vaciar el outbox y pull de datos maestros
 *   (`syncPull`). El primer pull enrola la caja: terminal, catálogo, medios
 *   de pago y rangos DIAN. Sin emparejar el latido
 *   sigue (docs/arquitectura.md §5): la venta exige el reloj verificado, y una
 *   caja enrolada puede vender antes de emparejarse; sus eventos esperan.
 * - Si el servidor rechaza la identidad, espera `authBackoffMs` (5 min) antes
 *   de reintentar. Si rechazó el secreto (`DEVICE_AUTH_FAILED`),
 *   `DeviceSession` ya apartó la credencial como rechazada: el estado pide
 *   emparejar de nuevo y el latido sigue en el ciclo normal. Una caja revocada
 *   llega ahí sola: el sync le rechaza el token (`UNAUTHENTICATED`), el
 *   transporte pide otro y el servidor niega el secreto.
 * - Mientras no haya credencial activa, prueba la rechazada cada
 *   `rejectedRetryMs` (5 min) durante `rejectedFastWindowMs` (1 h), y luego
 *   cada `rejectedSlowRetryMs` (30 min), sin límite. Si el servidor la acepta
 *   (el rechazo vino de un backend mal configurado), la caja vuelve sola y
 *   vacía el outbox. Emparejar de nuevo descarta la rechazada. Si la
 *   credencial negada no se pudo apartar (archivo bloqueado), cuenta como
 *   rechazada: no se vuelve a pedir token con ella en cada ciclo. Con la base
 *   marcada como vieja (`stale_since`) no se prueba: emparejar de nuevo pasa
 *   por la verificación de `lastLocalSeq` y esta prueba no.
 * - Si el archivo de la credencial existe pero no se pudo leer
 *   (`CredentialBusyError`: antivirus, copia de seguridad), el estado es
 *   `credential-busy` y se reintenta en el ciclo normal. Si sigue así
 *   `BUSY_NOTICE_AFTER_MS` (2 min), pasa a `credential-blocked` (revisar el
 *   antivirus o los permisos). Ninguno ofrece emparejar: solo descifrado
 *   fallido o archivo dañado es `credential-unreadable`.
 * - Las esperas largas (`authBackoffMs` y las de la rechazada) llevan ±20 %
 *   al azar: tras un rechazo masivo, las cajas no vuelven todas a la vez.
 * - Si el comercio está suspendido (`TENANT_SUSPENDED`), espera lo mismo y
 *   conserva credencial y token: al reactivarlo, el outbox se vacía solo.
 * - `pair(código)` empareja y dispara un ciclo enseguida.
 * - Hay un solo temporizador pendiente a la vez: programar el siguiente
 *   cancela el anterior. Si `pair` o `start` piden un ciclo mientras otro
 *   corre, el siguiente sale apenas este termine (el que corre pudo leer el
 *   estado de antes), no a los 15 s.
 */
import type { DevicePlatform } from '@mt-pos/shared-contracts';
import {
  type DeviceCredentialStore,
  DeviceSession,
  pairDevice,
  readCredential,
} from './device-session';
import { type GraphqlEndpoint, SyncTransportError } from './graphql-client';
import { BACKGROUND_TRANSACTION, type LocalDatabase } from './local-database';
import {
  normalizePairingInput,
  type PairingResult,
  type SyncProblem,
  type SyncStatus,
} from './sync-bridge';
import { pullChanges, type SyncPuller } from './sync-pull';
import {
  createGraphqlSyncTransport,
  type SyncTransport,
} from './sync-transport';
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
  /**
   * Filas de bitácora por página de `syncPull` (por defecto, las del
   * servidor: 500). Cada página se aplica en una transacción con tiempo
   * máximo; en Android cada sentencia cruza el puente de Capacitor y una
   * página grande puede vencer en un teléfono lento.
   */
  readonly pullPageSize?: number;
  /** Espera tras un rechazo de identidad (5 min por defecto). */
  readonly authBackoffMs?: number;
  /** Entre intentos con la credencial rechazada, al principio (5 min). */
  readonly rejectedRetryMs?: number;
  /** Cuánto dura el ritmo inicial de esos intentos (1 h). */
  readonly rejectedFastWindowMs?: number;
  /** Entre intentos con la credencial rechazada, después (30 min). */
  readonly rejectedSlowRetryMs?: number;
  /** Azar en [0, 1) para repartir las esperas largas (`Math.random`). */
  readonly random?: () => number;
  /**
   * Temporizador del envoltorio (librería agnóstica: sin `setTimeout`
   * global); en pruebas, uno manual.
   */
  readonly schedule: (run: () => void, ms: number) => { cancel(): void };
}

/**
 * Tiempo con el archivo de la credencial ocupado (fallo pasajero) antes de
 * cambiar «se reintentará sola» por el aviso de revisar el antivirus o los
 * permisos (`credential-blocked`). Un bloqueo del antivirus dura segundos.
 * Ninguno de los dos ofrece emparejar: emparejar no arregla un archivo que
 * no se deja leer (ni escribir) y gastaría un código de `--replace`.
 *
 * Se mide desde el primer ciclo que lo encontró ocupado. Un
 * `CREDENTIAL_BUSY` en la lectura del token no cuenta: la del ciclo sí leyó
 * el archivo. Si el bloqueo coincidiera siempre con la del token, el aviso
 * quedaría en `credential-busy`, que tampoco pide gastar nada.
 */
export const BUSY_NOTICE_AFTER_MS = 2 * 60_000;

export class SyncRunner {
  private readonly session: DeviceSession;
  private readonly now: () => Date;
  private readonly intervalMs: number;
  private readonly authBackoffMs: number;
  private readonly rejectedRetryMs: number;
  private readonly rejectedFastWindowMs: number;
  private readonly rejectedSlowRetryMs: number;
  private readonly random: () => number;
  private readonly schedule: SyncRunnerOptions['schedule'];

  private worker: SyncWorker | null = null;
  private transport: (SyncTransport & SyncPuller) | null = null;
  private workerTerminal: string | null = null;
  private timer: { cancel(): void } | null = null;
  private running: Promise<void> | null = null;
  /** Se pidió un ciclo mientras otro corría: repetir apenas termine. */
  private rerun = false;
  private stopped = true;
  private problem: SyncProblem | null = null;
  /** El servidor rechazó el secreto: la caja estuvo emparejada. */
  private rejected = false;
  /**
   * Intentos con la credencial rechazada: desde cuándo (en este arranque) y
   * cuándo toca el siguiente. Al arrancar se prueba enseguida.
   */
  private rejectedSinceMs: number | null = null;
  private nextRejectedAttemptMs = 0;
  /**
   * Desde cuándo los ciclos encuentran el archivo de la credencial ocupado
   * (fallo pasajero); `null` si el último lo leyó.
   */
  private busySinceMs: number | null = null;

  constructor(private readonly options: SyncRunnerOptions) {
    this.now = options.now ?? (() => new Date());
    this.intervalMs = options.intervalMs ?? 15_000;
    this.authBackoffMs = options.authBackoffMs ?? 5 * 60_000;
    this.rejectedRetryMs = options.rejectedRetryMs ?? 5 * 60_000;
    this.rejectedFastWindowMs = options.rejectedFastWindowMs ?? 60 * 60_000;
    this.rejectedSlowRetryMs = options.rejectedSlowRetryMs ?? 30 * 60_000;
    this.random = options.random ?? Math.random;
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
    this.soon();
  }

  /**
   * Detiene el ciclo. La promesa termina cuando acaba el ciclo en curso, si
   * lo hay: solo entonces se puede cerrar la base local.
   */
  stop(): Promise<void> {
    this.stopped = true;
    this.timer?.cancel();
    this.timer = null;
    return this.running ?? Promise.resolve();
  }

  /** Un ciclo ya (si hay uno en curso, espera ese). */
  runNow(): Promise<void> {
    this.running ??= this.cycle().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  async status(): Promise<SyncStatus> {
    const read = await readCredential(this.options.store);
    // Negada y sin apartar: para la interfaz es como si no estuviera.
    const credential =
      read.status === 'ok' && !this.session.isDenied(read.credential)
        ? read.credential
        : null;
    const [counts] = await this.options.db.transaction(
      (tx) =>
        tx.query<{ pending: number; review: number }>(
          `SELECT
           COALESCE(SUM(CASE WHEN status IN ('PENDING', 'SENT') AND needs_review = 0 THEN 1 ELSE 0 END), 0) AS pending,
           COALESCE(SUM(CASE WHEN needs_review = 1 THEN 1 ELSE 0 END), 0) AS review
         FROM outbox`,
          [],
        ),
      BACKGROUND_TRANSACTION,
    );
    const [state] = await this.options.db.transaction(
      (tx) =>
        tx.query<{
          last_sync_at: string | null;
          online: number | null;
          stale_since: string | null;
          initial_pull_at: string | null;
        }>(
          'SELECT last_sync_at, online, stale_since, initial_pull_at FROM sync_state WHERE id = 1',
          [],
        ),
      BACKGROUND_TRANSACTION,
    );
    const [config] = await this.options.db.transaction(
      (tx) =>
        tx.query<{ n: number }>(
          'SELECT COUNT(*) AS n FROM terminal_config WHERE id = 1',
          [],
        ),
      BACKGROUND_TRANSACTION,
    );
    const enrolled = Number(config?.n ?? 0) > 0;
    // Enrolarse exige credencial: una caja enrolada sin ella la perdió
    // (revocada o reemplazada), aunque se haya reiniciado desde el rechazo.
    // Debe emparejarse de nuevo con su base, no como terminal nueva.
    // La base vieja es lo más grave: bloquea la venta (regla 6).
    const problem = state?.stale_since
      ? 'stale-local-data'
      : read.status === 'unreadable'
        ? this.unreadableProblem(read.transient)
        : credential === null
          ? this.rejected || enrolled
            ? 'pairing-required'
            : 'not-paired'
          : // La credencial ya se lee: un aviso de ilegible del último ciclo
            // quedó viejo (no se repite hasta el próximo ciclo).
            this.problem === 'credential-busy' ||
              this.problem === 'credential-blocked' ||
              this.problem === 'credential-unreadable'
            ? null
            : this.problem;
    return {
      paired: credential !== null,
      enrolled,
      ready: enrolled && state?.initial_pull_at != null,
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
      this.rejectedSinceMs = null;
      this.nextRejectedAttemptMs = 0;
      this.problem = null;
      this.soon();
      return { ok: true, terminalId: credential.deviceId };
    } catch (error) {
      if (error instanceof SyncTransportError) {
        if (error.kind === 'network') return { ok: false, failure: 'OFFLINE' };
        if (error.kind === 'auth') {
          return {
            ok: false,
            failure:
              error.code === 'LOCAL_DATA_STALE'
                ? 'STALE_LOCAL_DATA'
                : 'INVALID_CODE',
          };
        }
      }
      return { ok: false, failure: 'SERVER' };
    }
  }

  /** Un ciclo enseguida, o apenas termine el que corre. */
  private soon(): void {
    if (this.running) this.rerun = true;
    else this.next(0);
  }

  /** Programa el siguiente ciclo; reemplaza al que estuviera pendiente. */
  private next(ms: number): void {
    this.timer?.cancel();
    this.timer = null;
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
      const read = await readCredential(this.options.store);
      this.busySinceMs =
        read.status === 'unreadable' && read.transient
          ? (this.busySinceMs ?? this.now().getTime())
          : null;
      let credential = read.status === 'ok' ? read.credential : null;
      // Negada y sin apartar (archivo bloqueado): cuenta como rechazada. Se
      // reintenta apartarla, sin red.
      if (credential && this.session.isDenied(credential)) {
        await this.session.setAsideDenied();
        credential = null;
      }
      let worker = this.workerFor(credential?.deviceId ?? null);
      const clock = await worker.checkClock();
      // Una ilegible no se cambia por la rechazada: el archivo sigue ahí y
      // solo emparejar de nuevo lo reemplaza.
      if (
        read.status !== 'unreadable' &&
        !credential &&
        clock !== 'offline' &&
        (await this.recoverRejected())
      ) {
        const again = await readCredential(this.options.store);
        credential = again.status === 'ok' ? again.credential : null;
        if (credential) worker = this.workerFor(credential.deviceId);
      }
      if (!credential) {
        this.problem =
          read.status === 'unreadable'
            ? this.unreadableProblem(read.transient)
            : this.rejected
              ? 'pairing-required'
              : 'not-paired';
        return;
      }
      if (clock === 'offline') {
        this.problem = 'offline';
        return;
      }
      const result = await worker.drain();
      wait = this.afterPush(result);
      if (!result.authError && !result.networkError) {
        wait = await this.pull(credential.deviceId);
      }
    } catch {
      // Error inesperado (p. ej. la base): se reintenta en el ciclo normal.
      this.problem = 'server';
    } finally {
      const again = this.rerun;
      this.rerun = false;
      this.next(again ? 0 : wait);
    }
  }

  /** Estado y próxima espera según el resultado del envío. */
  private afterPush(result: PushRoundResult): number {
    if (result.authError) return this.onAuthError(result.authCode);
    this.problem = result.networkError
      ? 'offline'
      : result.serverError
        ? 'server'
        : null;
    return this.intervalMs;
  }

  /**
   * Pull de datos maestros. Un error de servidor no cambia la espera: los
   * cambios llegan en el ciclo siguiente.
   */
  private async pull(terminal: string): Promise<number> {
    try {
      if (!this.transport) return this.intervalMs;
      await pullChanges(
        this.options.db,
        this.transport,
        terminal,
        undefined,
        this.options.pullPageSize,
      );
      return this.intervalMs;
    } catch (error) {
      if (error instanceof SyncTransportError) {
        if (error.kind === 'auth') return this.onAuthError(error.code ?? null);
        if (error.kind === 'network') {
          this.problem = 'offline';
          return this.intervalMs;
        }
      }
      this.problem = 'server';
      return this.intervalMs;
    }
  }

  /**
   * Prueba la credencial rechazada si ya toca (ver `rejectedRetryMs`).
   * Devuelve `true` si el servidor la aceptó y volvió a ser la activa.
   */
  private async recoverRejected(): Promise<boolean> {
    const nowMs = this.now().getTime();
    if (nowMs < this.nextRejectedAttemptMs) return false;
    this.rejectedSinceMs ??= nowMs;
    this.nextRejectedAttemptMs =
      nowMs +
      this.spread(
        nowMs - this.rejectedSinceMs < this.rejectedFastWindowMs
          ? this.rejectedRetryMs
          : this.rejectedSlowRetryMs,
      );
    let recovered: boolean;
    try {
      recovered = await this.session.recoverRejected(
        await this.recoverableTerminalId(),
      );
    } catch {
      // Sin red o error del servidor: se reintenta en el próximo turno.
      return false;
    }
    if (recovered) {
      this.rejected = false;
      this.rejectedSinceMs = null;
      this.nextRejectedAttemptMs = 0;
      this.problem = null;
    }
    return recovered;
  }

  /**
   * Terminal de la base local (`terminal_config`) con la que se puede probar
   * la rechazada; `null` sin enrolar o con la base marcada como vieja
   * (`stale_since`): emparejar verifica `lastLocalSeq` en el servidor, y esta
   * prueba no. Una copia restaurada no vuelve por aquí.
   */
  private async recoverableTerminalId(): Promise<string | null> {
    const [row] = await this.options.db.transaction(
      (tx) =>
        tx.query<{ terminal_id: string; stale_since: string | null }>(
          `SELECT t.terminal_id, s.stale_since
           FROM terminal_config t LEFT JOIN sync_state s ON s.id = 1
           WHERE t.id = 1`,
          [],
        ),
      BACKGROUND_TRANSACTION,
    );
    if (!row || row.stale_since) return null;
    return row.terminal_id;
  }

  /** `ms` ±20 % al azar. */
  private spread(ms: number): number {
    return Math.round(ms * (0.8 + 0.4 * this.random()));
  }

  /** El servidor rechazó la identidad: estado y espera antes de reintentar. */
  private onAuthError(code: string | null): number {
    if (code === 'DEVICE_AUTH_FAILED') {
      // DeviceSession ya apartó la credencial como rechazada. Sin credencial
      // el ciclo solo mide el reloj y prueba la rechazada con su propio
      // calendario: no hace falta esperar más que el ciclo normal.
      this.rejected = true;
      this.problem = 'pairing-required';
      const nowMs = this.now().getTime();
      this.rejectedSinceMs = nowMs;
      this.nextRejectedAttemptMs = nowMs + this.spread(this.rejectedRetryMs);
      return this.intervalMs;
    } else if (code === 'TENANT_SUSPENDED') {
      // El token sigue sirviendo; no hay que pedir otro.
      this.problem = 'suspended';
    } else if (code === 'NOT_PAIRED') {
      this.problem = this.rejected ? 'pairing-required' : 'not-paired';
    } else if (code === 'CREDENTIAL_UNREADABLE' || code === 'CREDENTIAL_BUSY') {
      // Falló entre la lectura del ciclo, que sí la leyó, y la del token. Se
      // reintenta en el ciclo normal, sin esperar más.
      this.problem = this.unreadableProblem(code === 'CREDENTIAL_BUSY');
      return this.intervalMs;
    } else {
      this.problem = 'auth';
      this.session.invalidate();
    }
    return this.spread(this.authBackoffMs);
  }

  /**
   * Un fallo pasajero al leer el archivo es `credential-busy` y, pasados
   * `BUSY_NOTICE_AFTER_MS`, `credential-blocked`. Si no se pudo descifrar o
   * está dañado, `credential-unreadable` (emparejar de nuevo).
   */
  private unreadableProblem(transient: boolean): SyncProblem {
    if (!transient) return 'credential-unreadable';
    return this.busySinceMs !== null &&
      this.now().getTime() - this.busySinceMs >= BUSY_NOTICE_AFTER_MS
      ? 'credential-blocked'
      : 'credential-busy';
  }

  /**
   * Worker para la terminal de la credencial (otro si la caja se re-empareja).
   * Sin credencial (`null`) solo se usa para el latido, que no lleva terminal.
   */
  private workerFor(terminal: string | null): SyncWorker {
    if (!this.worker || terminal !== this.workerTerminal) {
      this.transport = createGraphqlSyncTransport({
        ...this.options.endpoint,
        auth: this.session,
      });
      this.worker = new SyncWorker(this.options.db, this.transport, {
        terminalId: terminal ?? '',
        appVersion: this.options.appVersion,
        now: this.now,
      });
      this.workerTerminal = terminal;
    }
    return this.worker;
  }
}
