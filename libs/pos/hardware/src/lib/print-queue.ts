/**
 * Cola de impresión persistente (docs/specs/hardware.md §4). Los trabajos
 * viven en `print_job`, así que sobreviven a un cierre de la caja.
 *
 * - `enqueue` va **después** de confirmar la venta, en su propia transacción:
 *   nada de la impresión puede tumbar una venta (regla 1).
 * - Un trabajo a la vez por impresora, en orden. Una impresora caída no frena
 *   a las demás.
 * - Solo se reintenta lo que seguro no imprimió (`offline`, `timeout`).
 *   `uncertain`, o un cierre a mitad del envío, queda para que decida el
 *   cajero: reintentar solo duplicaría el tiquete.
 * - El pulso del cajón nunca pasa por aquí: un reintento tardío lo abriría sin
 *   nadie al frente. Se envía una sola vez con `HardwarePort.print`.
 */
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import {
  BACKGROUND_TRANSACTION,
  type LocalDatabase,
  type LocalTransaction,
} from '@mt-pos/pos-sync';
import { newId } from '@mt-pos/shared-domain';
import { MAX_PRINT_BYTES } from './hardware-bridge';
import {
  type HardwarePort,
  PrinterError,
  type PrinterErrorKind,
} from './hardware-port';

export const PRINT_JOB_KINDS = [
  'RECEIPT',
  'KITCHEN',
  'LABEL',
  'REPORT',
] as const;
export type PrintJobKind = (typeof PRINT_JOB_KINDS)[number];

export interface NewPrintJob {
  readonly printerId: string;
  readonly kind: PrintJobKind;
  /** Bytes ESC/POS, sin pulso de cajón. */
  readonly bytes: Uint8Array;
  /** Número del tiquete, para el cajero. Nunca datos del comprador. */
  readonly label?: string;
}

/** Largo máximo de `NewPrintJob.label`. */
export const MAX_PRINT_LABEL = 40;

/** Trabajo que todavía no ha salido, para la interfaz. Sin su contenido. */
export interface PrintJobInfo {
  readonly id: string;
  readonly printerId: string;
  readonly kind: PrintJobKind;
  /** `PENDING`: se sigue intentando. `FAILED`: espera al cajero. */
  readonly status: 'PENDING' | 'FAILED';
  /** `uncertain`: el tiquete pudo haber salido; hay que mirar el papel. */
  readonly errorKind: PrinterErrorKind | null;
  readonly attempts: number;
  readonly label: string | null;
  /** Cuándo se encoló; reimprimir no la cambia. */
  readonly createdAt: string;
}

/** Lo que usa la interfaz. */
export interface PrintQueuePort {
  /** Guarda el trabajo y devuelve su id. No espera a que se imprima. */
  enqueue(job: NewPrintJob): Promise<string>;
  /** Trabajos pendientes y fallidos, del más viejo al más nuevo. */
  list(): Promise<readonly PrintJobInfo[]>;
  /** Vuelve a imprimir un trabajo fallido. `false` si ya no está fallido. */
  retry(jobId: string): Promise<boolean>;
  /** Quita un trabajo fallido (salió bien o ya no hace falta). */
  dismiss(jobId: string): Promise<boolean>;
}

export interface PrintQueueOptions {
  readonly db: LocalDatabase;
  readonly hardware: Pick<HardwarePort, 'print'>;
  /** Temporizador del envoltorio (librería agnóstica); en pruebas, manual. */
  readonly schedule: (run: () => void, ms: number) => { cancel(): void };
  readonly now?: () => Date;
  /** Detalle de los errores, para el registro del envoltorio. */
  readonly onError?: (error: unknown) => void;
}

const RETRY_BASE_MS = 2_000;
const RETRY_MAX_MS = 60_000;
/** Pasado esto no se imprime solo: evita tiquetes viejos al prender la impresora. */
export const PRINT_GIVE_UP_MS = 10 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const KEEP_PRINTED_MS = 7 * DAY_MS;
const KEEP_FAILED_MS = 30 * DAY_MS;

interface PrinterWorker {
  running: Promise<void> | null;
  /** Llegó trabajo mientras corría: repetir apenas termine. */
  again: boolean;
  timer: { cancel(): void } | null;
}

interface PendingRow extends Record<string, string | number | null> {
  id: string;
  payload: string;
  attempts: number;
  /** Desde cuándo cuentan los 10 minutos. */
  since: string;
  next_attempt_at: string | null;
  sending_at: string | null;
}

type Next =
  | { readonly job: PendingRow }
  | { readonly waitMs: number }
  /** Se descartó el primero de la fila: mirar el siguiente. */
  | 'skipped'
  | 'empty';

/** Valida un trabajo antes de guardarlo. También la usa el IPC. */
export function assertPrintJob(job: NewPrintJob): void {
  const fail = (message: string): never => {
    throw new PrinterError('invalid', message);
  };
  if (typeof job?.printerId !== 'string' || !job.printerId) {
    fail('printerId inválido');
  }
  if (!PRINT_JOB_KINDS.includes(job.kind)) fail('Tipo de trabajo inválido');
  if (!(job.bytes instanceof Uint8Array)) {
    fail('El trabajo de impresión no son bytes');
  }
  if (job.bytes.byteLength === 0) fail('El trabajo de impresión está vacío');
  if (job.bytes.byteLength > MAX_PRINT_BYTES) {
    fail('El trabajo de impresión es demasiado grande');
  }
  const { label } = job;
  if (
    label !== undefined &&
    (typeof label !== 'string' || !label || label.length > MAX_PRINT_LABEL)
  ) {
    fail('Etiqueta del trabajo inválida');
  }
}

/** Hay una sola instancia por base: es la única que envía trabajos. */
export class PrintQueue implements PrintQueuePort {
  private readonly now: () => Date;
  private readonly workers = new Map<string, PrinterWorker>();
  private stopped = true;
  private lastPurgeMs = Number.NEGATIVE_INFINITY;

  constructor(private readonly options: PrintQueueOptions) {
    this.now = options.now ?? (() => new Date());
  }

  /** Retoma lo que quedó pendiente. No lanza: la caja abre igual (regla 1). */
  async start(): Promise<void> {
    if (!this.stopped) return;
    this.stopped = false;
    try {
      const printers = await this.background((tx) =>
        tx.query<{ printer_id: string }>(
          `SELECT DISTINCT printer_id FROM print_job WHERE status = 'PENDING'`,
          [],
        ),
      );
      for (const { printer_id } of printers) this.wake(printer_id);
      await this.purge();
    } catch (error) {
      this.options.onError?.(error);
    }
  }

  /** Deja de enviar y espera los envíos en curso; luego se cierra la base. */
  async stop(): Promise<void> {
    this.stopped = true;
    const running: Promise<void>[] = [];
    for (const worker of this.workers.values()) {
      worker.timer?.cancel();
      worker.timer = null;
      if (worker.running) running.push(worker.running);
    }
    await Promise.all(running);
  }

  async enqueue(job: NewPrintJob): Promise<string> {
    assertPrintJob(job);
    const id = newId();
    const payload = bytesToHex(job.bytes);
    await this.options.db.transaction(async (tx) => {
      await tx.execute(
        `INSERT INTO print_job (id, printer_id, kind, payload, label, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          id,
          job.printerId,
          job.kind,
          payload,
          job.label ?? null,
          this.now().toISOString(),
        ],
      );
      await skipWait(tx, job.printerId);
    });
    this.wake(job.printerId);
    return id;
  }

  async list(): Promise<readonly PrintJobInfo[]> {
    const rows = await this.background((tx) =>
      tx.query<{
        id: string;
        printer_id: string;
        kind: PrintJobKind;
        status: 'PENDING' | 'FAILED';
        last_error_kind: PrinterErrorKind | null;
        attempts: number;
        label: string | null;
        created_at: string;
      }>(
        `SELECT id, printer_id, kind, status, last_error_kind, attempts, label,
                created_at
         FROM print_job WHERE status IN ('PENDING', 'FAILED') ORDER BY rowid`,
        [],
      ),
    );
    return rows.map((row) => ({
      id: row.id,
      printerId: row.printer_id,
      kind: row.kind,
      status: row.status,
      errorKind: row.last_error_kind,
      attempts: Number(row.attempts),
      label: row.label,
      createdAt: row.created_at,
    }));
  }

  async retry(jobId: string): Promise<boolean> {
    // Los 10 minutos cuentan desde que el cajero lo pide.
    const printerId = await this.options.db.transaction(async (tx) => {
      const [row] = await tx.query<{ printer_id: string }>(
        `UPDATE print_job
         SET status = 'PENDING', attempts = 0, last_error_kind = NULL,
             next_attempt_at = NULL, sending_at = NULL, requested_at = ?
         WHERE id = ? AND status = 'FAILED'
         RETURNING printer_id`,
        [this.now().toISOString(), jobId],
      );
      if (row) await skipWait(tx, row.printer_id);
      return row?.printer_id;
    });
    if (printerId === undefined) return false;
    this.wake(printerId);
    return true;
  }

  async dismiss(jobId: string): Promise<boolean> {
    const rows = await this.options.db.transaction((tx) =>
      tx.query(
        `DELETE FROM print_job WHERE id = ? AND status = 'FAILED' RETURNING id`,
        [jobId],
      ),
    );
    return rows.length > 0;
  }

  /** Atiende la impresora ya, o apenas termine lo que está haciendo. */
  private wake(printerId: string): void {
    if (this.stopped) return;
    let worker = this.workers.get(printerId);
    if (!worker) {
      worker = { running: null, again: false, timer: null };
      this.workers.set(printerId, worker);
    }
    if (worker.running) {
      worker.again = true;
      return;
    }
    worker.timer?.cancel();
    worker.timer = null;
    worker.running = this.run(printerId, worker);
  }

  private async run(printerId: string, worker: PrinterWorker): Promise<void> {
    let waitMs: number | null;
    try {
      waitMs = await this.drain(printerId);
    } catch (error) {
      // Falló la base, no la impresora. Un trabajo ya enviado conserva
      // `sending_at` y en la próxima vuelta queda por revisar, sin repetirse.
      this.options.onError?.(error);
      waitMs = RETRY_MAX_MS;
    }
    worker.running = null;
    const again = worker.again;
    worker.again = false;
    if (this.stopped) return;
    if (again) this.wake(printerId);
    else if (waitMs !== null) {
      worker.timer = this.options.schedule(() => this.wake(printerId), waitMs);
    }
  }

  /** Imprime hasta vaciar la fila (`null`) o hasta que toque esperar (ms). */
  private async drain(printerId: string): Promise<number | null> {
    while (!this.stopped) {
      const next = await this.background((tx) => this.take(tx, printerId));
      if (next === 'skipped') continue;
      if (next === 'empty') {
        await this.purge();
        return null;
      }
      if ('waitMs' in next) return next.waitMs;
      await this.send(printerId, next.job);
    }
    return null;
  }

  /** Toma el primero de la fila y lo marca como «enviando». */
  private async take(tx: LocalTransaction, printerId: string): Promise<Next> {
    // Por rowid (orden de llegada): el reloj del equipo puede retroceder.
    const [job] = await tx.query<PendingRow>(
      `SELECT id, payload, attempts, next_attempt_at, sending_at,
              COALESCE(requested_at, created_at) AS since
       FROM print_job WHERE printer_id = ? AND status = 'PENDING'
       ORDER BY rowid LIMIT 1`,
      [printerId],
    );
    if (!job) return 'empty';
    if (job.sending_at !== null) {
      await fail(tx, job.id, 'uncertain');
      return 'skipped';
    }
    const nowMs = this.now().getTime();
    // Valor absoluto: si el reloj retrocedió, tampoco se intenta por horas.
    if (Math.abs(nowMs - Date.parse(job.since)) >= PRINT_GIVE_UP_MS) {
      await fail(tx, job.id, null);
      return 'skipped';
    }
    if (job.next_attempt_at !== null) {
      const waitMs = Date.parse(job.next_attempt_at) - nowMs;
      // Más que la espera máxima solo pasa si el reloj retrocedió: ya toca.
      if (waitMs > 0 && waitMs <= RETRY_MAX_MS) return { waitMs };
    }
    await tx.execute(
      `UPDATE print_job SET sending_at = ?, attempts = attempts + 1 WHERE id = ?`,
      [this.now().toISOString(), job.id],
    );
    return { job };
  }

  private async send(printerId: string, job: PendingRow): Promise<void> {
    let error: PrinterErrorKind | null = null;
    try {
      await this.options.hardware.print(printerId, hexToBytes(job.payload));
    } catch (cause) {
      this.options.onError?.(cause);
      // Un error sin tipo no dice si alcanzó a imprimir.
      error = cause instanceof PrinterError ? cause.kind : 'uncertain';
    }
    await this.background(async (tx) => {
      const nowMs = this.now().getTime();
      if (error === null) {
        await tx.execute(
          `UPDATE print_job
           SET status = 'PRINTED', printed_at = ?, sending_at = NULL,
               next_attempt_at = NULL, last_error_kind = NULL
           WHERE id = ?`,
          [new Date(nowMs).toISOString(), job.id],
        );
      } else if (error === 'offline' || error === 'timeout') {
        const delay = Math.min(
          RETRY_BASE_MS * 2 ** Number(job.attempts),
          RETRY_MAX_MS,
        );
        await tx.execute(
          `UPDATE print_job
           SET sending_at = NULL, last_error_kind = ?, next_attempt_at = ?
           WHERE id = ?`,
          [error, new Date(nowMs + delay).toISOString(), job.id],
        );
      } else {
        await fail(tx, job.id, error);
      }
    });
  }

  /** Una vez al día: el tiquete puede traer datos del comprador. */
  private async purge(): Promise<void> {
    const nowMs = this.now().getTime();
    if (Math.abs(nowMs - this.lastPurgeMs) < DAY_MS) return;
    await this.background((tx) =>
      tx.execute(
        `DELETE FROM print_job
         WHERE (status = 'PRINTED' AND printed_at < ?)
            OR (status = 'FAILED'
                AND COALESCE(requested_at, created_at) < ?)`,
        [
          new Date(nowMs - KEEP_PRINTED_MS).toISOString(),
          new Date(nowMs - KEEP_FAILED_MS).toISOString(),
        ],
      ),
    );
    this.lastPurgeMs = nowMs;
  }

  /** Su código no anida transacciones: si vence, no arrastra a un cobro. */
  private background<T>(work: (tx: LocalTransaction) => Promise<T>) {
    return this.options.db.transaction(work, BACKGROUND_TRANSACTION);
  }
}

/** Queda para el cajero. Sin `kind` conserva el último error (venció). */
function fail(
  tx: LocalTransaction,
  id: string,
  kind: PrinterErrorKind | null,
): Promise<void> {
  return tx.execute(
    `UPDATE print_job
     SET status = 'FAILED', sending_at = NULL, next_attempt_at = NULL,
         last_error_kind = COALESCE(?, last_error_kind, 'offline')
     WHERE id = ?`,
    [kind, id],
  );
}

/** Con un trabajo nuevo se prueba la impresora ya, sin esperar el turno. */
function skipWait(tx: LocalTransaction, printerId: string): Promise<void> {
  return tx.execute(
    `UPDATE print_job SET next_attempt_at = NULL
     WHERE printer_id = ? AND status = 'PENDING'`,
    [printerId],
  );
}
