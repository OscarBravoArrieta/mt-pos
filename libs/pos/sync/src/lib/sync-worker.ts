import {
  EVENT_CAPABILITIES,
  SYNC_PROTOCOL_VERSION,
  type SyncEvent,
  type SyncEventResult,
} from '@mt-pos/shared-contracts';
import {
  BACKGROUND_TRANSACTION,
  type LocalDatabase,
  type LocalTransaction,
} from './local-database';
import { readOutboxEvent } from './outbox';
import {
  lastLocalSeqIn,
  applyStaleClearance,
  markStaleBase,
  recordServerProgress,
} from './stale-base';
import {
  hasCapability,
  SyncTransportError,
  type SyncTransport,
} from './sync-transport';

export interface SyncWorkerContext {
  readonly terminalId: string;
  readonly appVersion: string;
  /** Reloj del dispositivo, inyectado para poder probar. */
  readonly now: () => Date;
}

export interface SyncWorkerOptions {
  /** Eventos por lote. */
  readonly batchSize: number;
  /** Espera antes de reintentar un FAILED: base × 2^(intentos − 1), con tope. */
  readonly retryBaseMs: number;
  readonly retryMaxMs: number;
}

export interface PushRoundResult {
  readonly sent: number;
  readonly applied: number;
  readonly rejected: number;
  readonly failed: number;
  readonly conflicts: number;
  /** El lote no llegó al servidor (sin red): los eventos quedan en SENT. */
  readonly networkError: boolean;
  /** El servidor respondió con error (no es falta de red): quedan en SENT. */
  readonly serverError: boolean;
  /**
   * La identidad de la caja no sirve (sin emparejar, token o secreto
   * rechazado): quedan en SENT. `authCode` dice cuál (`NOT_PAIRED`,
   * `DEVICE_AUTH_FAILED`, `UNAUTHENTICATED`…). No es falta de red: la caja
   * no se marca offline.
   */
  readonly authError: boolean;
  readonly authCode: string | null;
  /** Otro envío estaba en curso; este no hizo nada. */
  readonly skipped: boolean;
}

const EMPTY: PushRoundResult = {
  sent: 0,
  applied: 0,
  rejected: 0,
  failed: 0,
  conflicts: 0,
  networkError: false,
  serverError: false,
  authError: false,
  authCode: null,
  skipped: false,
};

/**
 * Envía el outbox a la nube (docs/arquitectura.md §2). Corre aparte del
 * camino de la venta (regla 1): la venta solo escribe en el outbox.
 *
 * Por lote:
 * 1. Toma eventos PENDING o SENT, en orden de `local_seq`, que no estén en
 *    revisión (`needs_review`) ni esperando su próximo intento
 *    (`next_attempt_at`). Así un conflicto permanente no ocupa el lote.
 *    Tampoco toma los tipos de evento que el servidor no anunció
 *    (`EVENT_CAPABILITIES`): esperan sin frenar a los demás.
 * 2. Los marca SENT y los envía FUERA de la transacción (la red nunca va
 *    dentro de una). Un solo envío a la vez por worker.
 * 3. Aplica la respuesta (mapeo de local-sync.sql y 003):
 *    APPLIED y REJECTED quedan así; FAILED vuelve a PENDING con espera
 *    creciente; CONFLICT vuelve a PENDING marcado para revisión. Un evento
 *    sin resultado queda en SENT y se reenvía (el servidor deduplica).
 * 4. Guarda en `sync_state` el desfase del reloj y si hay red.
 */
export class SyncWorker {
  private readonly options: SyncWorkerOptions;
  private inFlight = false;
  /**
   * Capacidades del último latido. Vacías hasta el primero: los eventos que
   * dependen de una esperan. Si el latido falla, quedan las conocidas.
   */
  private capabilities: readonly string[] = [];

  constructor(
    private readonly db: LocalDatabase,
    private readonly transport: SyncTransport,
    private readonly ctx: SyncWorkerContext,
    options: Partial<SyncWorkerOptions> = {},
  ) {
    this.options = {
      batchSize: 100,
      retryBaseMs: 5_000,
      retryMaxMs: 10 * 60_000,
      ...options,
    };
  }

  /** Un lote. Si ya hay un envío en curso, no hace nada (`skipped`). */
  async pushOnce(): Promise<PushRoundResult> {
    if (this.inFlight) return { ...EMPTY, skipped: true };
    this.inFlight = true;
    try {
      return await this.pushBatch();
    } finally {
      this.inFlight = false;
    }
  }

  /** Tipos de evento que el servidor no anunció: se quedan en el outbox. */
  private heldEventTypes(): string[] {
    return Object.entries(EVENT_CAPABILITIES)
      .filter(
        ([, needed]) =>
          !hasCapability({ capabilities: this.capabilities }, needed),
      )
      .map(([eventType]) => eventType);
  }

  private async pushBatch(): Promise<PushRoundResult> {
    const held = this.heldEventTypes();
    const events = await this.db.transaction(async (tx) => {
      const rows = await tx.query<{ local_seq: number; payload: string }>(
        `SELECT local_seq, payload FROM outbox
          WHERE status IN ('PENDING', 'SENT')
            AND needs_review = 0
            AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
            AND event_type NOT IN (${held.map(() => '?').join(', ')})
          ORDER BY local_seq LIMIT ?`,
        [this.ctx.now().toISOString(), ...held, this.options.batchSize],
      );
      const ready: SyncEvent[] = [];
      for (const row of rows) {
        let event: SyncEvent;
        try {
          event = readOutboxEvent(row);
        } catch {
          // Fila corrupta: se aparta para revisión, no traba al resto.
          await tx.execute(
            `UPDATE outbox SET needs_review = 1, last_error = 'CORRUPT_PAYLOAD' WHERE local_seq = ?`,
            [row.local_seq],
          );
          continue;
        }
        await tx.execute(
          `UPDATE outbox SET status = 'SENT', sent_at = ? WHERE local_seq = ?`,
          [this.ctx.now().toISOString(), row.local_seq],
        );
        ready.push(event);
      }
      return ready;
    }, BACKGROUND_TRANSACTION);
    if (events.length === 0) return EMPTY;

    const sentAt = this.ctx.now();
    let response;
    try {
      response = await this.transport.push({
        terminalId: this.ctx.terminalId,
        deviceSentAt: sentAt.toISOString(),
        appVersion: this.ctx.appVersion,
        protocolVersion: SYNC_PROTOCOL_VERSION,
        events,
      });
    } catch (error) {
      const network =
        !(error instanceof SyncTransportError) || error.kind === 'network';
      const auth = error instanceof SyncTransportError && error.kind === 'auth';
      if (network) await this.setOnline(false);
      return {
        ...EMPTY,
        sent: events.length,
        networkError: network,
        serverError: !network && !auth,
        authError: auth,
        authCode: auth ? (error.code ?? null) : null,
      };
    }
    const receivedAt = this.ctx.now();

    const counts = { applied: 0, rejected: 0, failed: 0, conflicts: 0 };
    await this.db.transaction(async (tx) => {
      for (const result of response.results) {
        await this.applyResult(tx, result, receivedAt, response.serverTime);
        if (result.status === 'APPLIED') counts.applied++;
        else if (result.status === 'REJECTED') counts.rejected++;
        else if (result.status === 'FAILED') counts.failed++;
        else counts.conflicts++;
      }
      await this.recordServerContact(
        tx,
        response.serverTime,
        response.serverProtocolMin,
        receivedAt,
      );
      await tx.execute('UPDATE sync_state SET last_sync_at = ? WHERE id = 1', [
        receivedAt.toISOString(),
      ]);
      // ¿La base local va atrás de lo que el servidor ya recibió? (regla 6)
      await recordServerProgress(
        tx,
        response.lastReceivedSeq,
        response.serverTime,
      );
      // ¿Soporte la desbloqueó? Después de los resultados: ve las detecciones
      // y las respuestas de esta misma respuesta.
      await applyStaleClearance(
        tx,
        response.lastReceivedSeq,
        response.staleClearedAt,
      );
    }, BACKGROUND_TRANSACTION);
    return { ...EMPTY, sent: events.length, ...counts };
  }

  /**
   * Latido: consulta la hora del servidor aunque no haya eventos, para que el
   * bloqueo por reloj y la marca de contingencia no dependan de vender.
   * También trae las capacidades que deciden qué eventos se envían.
   */
  async checkClock(): Promise<'online' | 'offline'> {
    try {
      const info = await this.transport.serverInfo();
      this.capabilities = Array.isArray(info.capabilities)
        ? info.capabilities
        : [];
      const receivedAt = this.ctx.now();
      await this.db.transaction(async (tx) => {
        await this.recordServerContact(
          tx,
          info.serverTime,
          info.serverProtocolMin,
          receivedAt,
        );
        // La caja empieza a manejar turnos cuando el servidor los entiende,
        // y ya no vuelve atrás (docs/specs/turnos.md).
        if (hasCapability(info, 'cashShifts')) {
          await tx.execute(
            `UPDATE sync_state SET cash_shifts_since = ?
                WHERE id = 1 AND cash_shifts_since IS NULL`,
            [info.serverTime],
          );
        }
      }, BACKGROUND_TRANSACTION);
      return 'online';
    } catch (error) {
      const network =
        !(error instanceof SyncTransportError) || error.kind === 'network';
      if (network) await this.setOnline(false);
      return network ? 'offline' : 'online';
    }
  }

  /**
   * Envía lotes hasta vaciar el outbox, perder la red o dejar de avanzar (un
   * lote que no confirma nada). Devuelve el total.
   */
  async drain(maxRounds = 1000): Promise<PushRoundResult> {
    let total = EMPTY;
    for (let round = 0; round < maxRounds; round++) {
      const r = await this.pushOnce();
      total = {
        sent: total.sent + r.sent,
        applied: total.applied + r.applied,
        rejected: total.rejected + r.rejected,
        failed: total.failed + r.failed,
        conflicts: total.conflicts + r.conflicts,
        networkError: r.networkError,
        serverError: r.serverError,
        authError: r.authError,
        authCode: r.authCode,
        skipped: r.skipped,
      };
      if (
        r.skipped ||
        r.sent === 0 ||
        r.networkError ||
        r.serverError ||
        r.authError ||
        r.applied + r.rejected === 0
      ) {
        break;
      }
    }
    return total;
  }

  private async applyResult(
    tx: LocalTransaction,
    result: SyncEventResult,
    receivedAt: Date,
    serverTime: string,
  ): Promise<void> {
    // Solo se tocan filas aún pendientes: una respuesta tardía de otro envío
    // nunca devuelve a PENDING un evento ya APPLIED.
    switch (result.status) {
      case 'APPLIED':
      case 'REJECTED':
        await tx.execute(
          `UPDATE outbox SET status = ?, acked_at = ?, last_error = ?, next_attempt_at = NULL
            WHERE event_id = ? AND status IN ('PENDING', 'SENT')`,
          [
            result.status,
            receivedAt.toISOString(),
            result.error ?? null,
            result.eventId,
          ],
        );
        return;
      case 'FAILED': {
        const [row] = await tx.query<{ attempts: number }>(
          'SELECT attempts FROM outbox WHERE event_id = ?',
          [result.eventId],
        );
        const attempts = (row?.attempts ?? 0) + 1;
        const waitMs = Math.min(
          this.options.retryBaseMs * 2 ** (attempts - 1),
          this.options.retryMaxMs,
        );
        await tx.execute(
          `UPDATE outbox SET status = 'PENDING', attempts = ?, last_error = ?, next_attempt_at = ?
            WHERE event_id = ? AND status IN ('PENDING', 'SENT')`,
          [
            attempts,
            `FAILED: ${result.error ?? ''}`,
            new Date(receivedAt.getTime() + waitMs).toISOString(),
            result.eventId,
          ],
        );
        return;
      }
      case 'CONFLICT':
        // No cambia solo: se aparta para revisión y deja pasar a los siguientes.
        await tx.execute(
          `UPDATE outbox SET status = 'PENDING', attempts = attempts + 1, last_error = ?, needs_review = 1
            WHERE event_id = ? AND status IN ('PENDING', 'SENT')`,
          [`CONFLICT: ${result.error ?? ''}`, result.eventId],
        );
        if (result.error === 'LOCAL_SEQ_REUSED') {
          // Otro evento ya usó este local_seq: la base es una copia (regla 6).
          await markStaleBase(tx, serverTime, await lastLocalSeqIn(tx), null);
        }
        return;
    }
  }

  /**
   * Desfase = hora del dispositivo al recibir − hora del servidor al responder.
   * El servidor fija su hora al final, así que el error es solo el viaje de
   * vuelta. Si la hora no se puede leer, se conserva la medición anterior.
   */
  private async recordServerContact(
    tx: LocalTransaction,
    serverTime: string,
    serverProtocolMin: number,
    receivedAt: Date,
  ): Promise<void> {
    const server = Date.parse(serverTime);
    const skew = Number.isNaN(server) ? null : receivedAt.getTime() - server;
    await tx.execute(
      `INSERT INTO sync_state (id, terminal_id, clock_skew_ms, server_protocol_min, online)
         VALUES (1, ?, ?, ?, 1)
       ON CONFLICT (id) DO UPDATE SET
         clock_skew_ms = COALESCE(excluded.clock_skew_ms, sync_state.clock_skew_ms),
         server_protocol_min = excluded.server_protocol_min,
         online = 1`,
      [this.ctx.terminalId, skew, serverProtocolMin],
    );
  }

  private setOnline(online: boolean): Promise<void> {
    return this.db.transaction(
      (tx) =>
        tx.execute(
          `INSERT INTO sync_state (id, terminal_id, online) VALUES (1, ?, ?)
         ON CONFLICT (id) DO UPDATE SET online = excluded.online`,
          [this.ctx.terminalId, online ? 1 : 0],
        ),
      BACKGROUND_TRANSACTION,
    );
  }
}
