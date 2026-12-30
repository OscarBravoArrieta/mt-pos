import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  Prisma,
  TenantPrismaService,
  type TenantPrismaClient,
} from '@mt-pos/backend-tenancy';
import {
  SHIFT_OPENED,
  SYNC_PROTOCOL_VERSION,
  type SyncErrorCode,
  type SyncEvent,
  type SyncEventResult,
  type SyncPushRequest,
  type SyncPushResponse,
} from '@mt-pos/shared-contracts';
import {
  ConflictEventError,
  MissingDependencyError,
  RejectEventError,
  SYNC_EVENT_HANDLERS,
  type SyncEventHandler,
} from './event-handler';

/** Versión mínima de protocolo para sesiones nuevas de la caja. */
export const SERVER_PROTOCOL_MIN = SYNC_PROTOCOL_VERSION;

export interface SyncPushOptions {
  /**
   * Cuánto tiempo se reintenta un evento cuya dependencia aún no llegó (turno,
   * producto, medio de pago) antes de pasarlo a revisión. Por defecto 24 h:
   * deja margen dentro de las 48 h de la DIAN.
   */
  readonly dependencyGraceMs: number;
}

export const SYNC_PUSH_OPTIONS = Symbol('SYNC_PUSH_OPTIONS');
const DEFAULT_OPTIONS: SyncPushOptions = {
  dependencyGraceMs: 24 * 60 * 60 * 1000,
};

/** Tiempos de la transacción: un envío simultáneo espera el bloqueo del otro. */
const TX_OPTIONS = { maxWait: 10_000, timeout: 20_000 } as const;
const MAX_ATTEMPTS = 3;

type Outcome =
  | { kind: 'status'; status: 'APPLIED' | 'REJECTED' | 'FAILED' }
  | { kind: 'conflict'; code: SyncErrorCode; detail: string };

/** Errores de Prisma que dependen solo de los datos: reintentar no sirve. */
const DATA_ERROR_CODES = new Set([
  'P2000', // valor demasiado largo
  'P2006', // valor inválido para el campo
  'P2007', // error de validación de datos
  'P2011', // nulo en un campo obligatorio
  'P2012', // falta un valor obligatorio
  'P2020', // valor fuera de rango
  'P2023', // dato de columna inconsistente (p. ej. uuid inválido)
]);

/**
 * Recibe el lote de `syncPush` y aplica cada evento una sola vez.
 * Casos: skill .claude/skills/nuevo-evento-sync, paso 3.
 *
 * - Primero la identidad: un duplicado (`eventId` en APPLIED o REJECTED) se
 *   responde con lo guardado, aunque su tipo o versión ya no tengan soporte.
 * - Nuevo: se registra en `ProcessedEvent` y se aplica en la misma transacción.
 * - FAILED anterior: se reclama (`updateMany` sobre FAILED) y se reintenta.
 * - Misma `(terminalId, localSeq)` con otro `eventId`, el mismo `eventId`
 *   desde otra terminal, o un hecho que ya existe con otro evento
 *   (`ConflictEventError`, p. ej. `SALE_ID_EXISTS`): CONFLICT, guardado en
 *   `SyncConflict`, sin reintentos.
 * - Dependencia pendiente (P2003: turno, producto o medio de pago que aún no
 *   llega): FAILED y la caja reintenta; pasadas `dependencyGraceMs` desde el
 *   primer intento, REJECTED para revisión (decidido el 1 dic 2026).
 * - Si lo que no llegó es el turno, una venta o una apertura del cajón no se
 *   rechaza: se aplica sin turno, con incidencia en `SyncConflict`. Enseguida
 *   si la apertura del turno ya quedó rechazada o en conflicto; si no, al
 *   vencer el plazo (decidido el 30 dic 2026).
 * - Forma inválida, tipo o versión sin soporte, o dato que Prisma no acepta:
 *   REJECTED, guardado en `SyncRejection`.
 *
 * Al cliente solo le llega un código (`SyncErrorCode`); el detalle queda en el
 * servidor. Un evento atascado nunca frena a los siguientes del lote.
 */
@Injectable()
export class SyncPushService {
  private readonly logger = new Logger(SyncPushService.name);
  private readonly handlers: ReadonlyMap<string, SyncEventHandler>;
  private readonly options: SyncPushOptions;

  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    @Inject(SYNC_EVENT_HANDLERS) handlers: readonly SyncEventHandler[],
    @Optional() @Inject(SYNC_PUSH_OPTIONS) options?: Partial<SyncPushOptions>,
  ) {
    this.handlers = new Map(handlers.map((h) => [h.eventType, h]));
    this.options = { ...DEFAULT_OPTIONS, ...options };
  }

  async push(request: SyncPushRequest): Promise<SyncPushResponse> {
    const prisma = await this.tenantPrisma.client();
    const results: SyncEventResult[] = [];
    const events = [...request.events].sort((a, b) => a.localSeq - b.localSeq);
    for (const event of events) {
      results.push(await this.processEvent(prisma, request, event));
    }
    const serverTime = new Date();
    await this.recordDeviceState(prisma, request, events, results, serverTime);
    return {
      serverTime: serverTime.toISOString(),
      serverProtocolMin: SERVER_PROTOCOL_MIN,
      results,
    };
  }

  private async processEvent(
    prisma: TenantPrismaClient,
    request: SyncPushRequest,
    event: SyncEvent,
  ): Promise<SyncEventResult> {
    try {
      if (event.terminalId !== request.terminalId) {
        return this.conflict(
          prisma,
          event,
          'TERMINAL_MISMATCH',
          'El evento es de otra terminal que el lote',
        );
      }
      // 1. Identidad, antes que tipo y versión.
      const known = await this.identity(prisma, event);
      if (known) {
        if (known.kind === 'conflict') {
          return this.conflict(prisma, event, known.code, known.detail);
        }
        if (known.status !== 'FAILED') {
          return { eventId: event.eventId, status: known.status };
        }
      }
      // 2. Tipo y versión, solo para eventos nuevos o FAILED.
      const handler = this.handlers.get(event.eventType);
      if (!handler) {
        return this.reject(
          prisma,
          event,
          'UNSUPPORTED_EVENT_TYPE',
          `Tipo de evento sin soporte: ${event.eventType}`,
        );
      }
      if (!handler.protocolVersions.includes(event.protocolVersion)) {
        return this.reject(
          prisma,
          event,
          'UNSUPPORTED_PROTOCOL_VERSION',
          `Versión ${event.protocolVersion} sin conversor para ${event.eventType}`,
        );
      }
      return await this.apply(prisma, event, handler);
    } catch (error) {
      // Ni siquiera se pudo registrar el resultado: FAILED y la caja reintenta.
      return this.fail(prisma, event, error);
    }
  }

  private async apply(
    prisma: TenantPrismaClient,
    event: SyncEvent,
    handler: SyncEventHandler,
    /** Por qué se aplica sin su turno; `null` = con el turno que declara. */
    lostShift: string | null = null,
  ): Promise<SyncEventResult> {
    const receivedAt = new Date();
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const outcome = await prisma.$transaction(
          (tx) => this.applyOnce(tx, event, handler, receivedAt, lostShift),
          TX_OPTIONS,
        );
        if (outcome.kind === 'conflict') {
          return this.conflict(prisma, event, outcome.code, outcome.detail);
        }
        return { eventId: event.eventId, status: outcome.status };
      } catch (error) {
        if (error instanceof RejectEventError) {
          return this.reject(prisma, event, error.code, error.detail);
        }
        if (error instanceof ConflictEventError) {
          return this.conflict(prisma, event, error.code, error.detail);
        }
        if (isKnownError(error, 'P2028')) {
          // La transacción venció esperando un bloqueo: otro envío del mismo
          // evento, o una conciliación de StockBalance en curso. Si otro lo
          // registró, se reevalúa; si no, se reintenta y, si persiste, FAILED
          // (la caja reintenta). Nunca REJECTED: la venta es válida.
          if (await this.registeredByAnother(prisma, event)) {
            const known = await this.reevaluate(prisma, event);
            if (known) return known;
            continue;
          }
          if (attempt < MAX_ATTEMPTS) continue;
          return this.fail(prisma, event, error);
        }
        if (isKnownError(error, 'P2002')) {
          // ¿Otro envío ya registró este evento (o su localSeq)? Se reevalúa
          // como duplicado o conflicto. La fila FAILED del propio evento no
          // cuenta. Si no, chocó una llave de negocio: se reintenta y, si
          // persiste, REJECTED.
          if (await this.registeredByAnother(prisma, event)) {
            const known = await this.reevaluate(prisma, event);
            if (known) return known;
            continue;
          }
          if (attempt < MAX_ATTEMPTS) continue;
          return this.reject(
            prisma,
            event,
            'DUPLICATE_UNIQUE_VALUE',
            `Valor único repetido (${uniqueTarget(error as Prisma.PrismaClientKnownRequestError)})`,
          );
        }
        if (isWriteConflict(error) && attempt < MAX_ATTEMPTS) {
          // Interbloqueo o conflicto de serialización (p. ej. dos cajas sobre
          // el mismo StockBalance): Postgres deshizo la transacción entera.
          continue;
        }
        if (
          isKnownError(error, 'P2003') ||
          error instanceof MissingDependencyError
        ) {
          return this.dependencyPending(
            prisma,
            event,
            handler,
            error,
            lostShift,
          );
        }
        if (
          error instanceof Prisma.PrismaClientValidationError ||
          (error instanceof Prisma.PrismaClientKnownRequestError &&
            DATA_ERROR_CODES.has(error.code)) ||
          // SQL directo (StockBalance): excepción de datos de Postgres, clase
          // 22 (p. ej. 22003, cantidad fuera de Decimal(18,4)).
          rawSqlState(error)?.startsWith('22') === true
        ) {
          return this.reject(
            prisma,
            event,
            'INVALID_PAYLOAD',
            `Dato inválido (${errorLabel(error)})`,
          );
        }
        return this.fail(prisma, event, error);
      }
    }
    return this.fail(
      prisma,
      event,
      new Error('Demasiados reintentos por concurrencia'),
    );
  }

  /**
   * Otro envío registró este evento o su `localSeq` mientras se aplicaba:
   * se vuelve a mirar la identidad. Un conflicto (`LOCAL_SEQ_REUSED`) o un
   * estado final se responden ya; `null` (nuevo o FAILED) sigue reintentando.
   * Antes, un `localSeq` ocupado por otro evento agotaba los reintentos y
   * respondía FAILED, y la copia vieja se detectaba un ciclo tarde
   * (revisión del PR #30).
   */
  private async reevaluate(
    prisma: TenantPrismaClient,
    event: SyncEvent,
  ): Promise<SyncEventResult | null> {
    const known = await this.identity(prisma, event);
    if (!known) return null;
    if (known.kind === 'conflict') {
      return this.conflict(prisma, event, known.code, known.detail);
    }
    if (known.status === 'FAILED') return null;
    return { eventId: event.eventId, status: known.status };
  }

  /** Estado conocido del evento, fuera de transacción. `null` = evento nuevo. */
  private async identity(
    prisma: TenantPrismaClient,
    event: SyncEvent,
  ): Promise<Outcome | null> {
    const byId = await prisma.processedEvent.findUnique({
      where: { eventId: event.eventId },
    });
    if (byId) {
      if (byId.terminalId !== event.terminalId) {
        return {
          kind: 'conflict',
          code: 'EVENT_FROM_OTHER_TERMINAL',
          detail: 'El mismo eventId llegó desde otra terminal',
        };
      }
      if (byId.localSeq !== BigInt(event.localSeq)) {
        this.logger.warn(
          `Evento ${event.eventId} reenviado con otra localSeq (${event.localSeq}, antes ${byId.localSeq}): ¿se reconstruyó el outbox?`,
        );
      }
      return { kind: 'status', status: byId.status };
    }
    const bySeq = await prisma.processedEvent.findUnique({
      where: {
        terminalId_localSeq: {
          terminalId: event.terminalId,
          localSeq: BigInt(event.localSeq),
        },
      },
      select: { eventId: true, status: true },
    });
    if (bySeq?.eventId === event.eventId) {
      // Es este mismo evento: otro envío (un reenvío tras un tiempo de
      // espera) lo registró entre las dos lecturas. No es un local_seq
      // repetido: responderlo así marcaría a una caja sana como copia vieja
      // (revisión del PR #30).
      return { kind: 'status', status: bySeq.status };
    }
    if (bySeq) {
      return {
        kind: 'conflict',
        code: 'LOCAL_SEQ_REUSED',
        detail: `local_seq ${event.localSeq} ya la usó el evento ${bySeq.eventId}`,
      };
    }
    return null;
  }

  /** Una pasada dentro de la transacción. Lanza si el efecto falla (rollback). */
  private async applyOnce(
    tx: Prisma.TransactionClient,
    event: SyncEvent,
    handler: SyncEventHandler,
    receivedAt: Date,
    lostShift: string | null,
  ): Promise<Outcome> {
    const byId = await tx.processedEvent.findUnique({
      where: { eventId: event.eventId },
    });
    if (byId) {
      if (byId.status !== 'FAILED') {
        return { kind: 'status', status: byId.status };
      }
      // Reclamo: solo un reintento puede pasar de FAILED a APPLIED.
      const claimed = await tx.processedEvent.updateMany({
        where: { eventId: event.eventId, status: 'FAILED' },
        data: { status: 'APPLIED', error: null },
      });
      if (claimed.count !== 1) {
        const now = await tx.processedEvent.findUniqueOrThrow({
          where: { eventId: event.eventId },
        });
        return { kind: 'status', status: now.status };
      }
    } else {
      await tx.processedEvent.create({
        data: {
          eventId: event.eventId,
          terminalId: event.terminalId,
          localSeq: BigInt(event.localSeq),
          eventType: event.eventType,
          status: 'APPLIED',
        },
      });
    }
    if (lostShift === null) {
      await handler.apply(tx, event, receivedAt);
    } else {
      const payload = { ...(event.payload as object), shiftId: null };
      await handler.apply(
        tx,
        { ...event, payload: payload as SyncEvent['payload'] },
        receivedAt,
      );
      await this.recordLostShift(tx, event, lostShift);
    }
    return { kind: 'status', status: 'APPLIED' };
  }

  /**
   * Incidencia de un hecho aplicado sin su turno, en la misma transacción. El
   * handler pudo dejar otra del mismo evento (única por evento y terminal): se
   * suma a esa, y siempre queda el sobre original, con el turno declarado.
   */
  private async recordLostShift(
    tx: Prisma.TransactionClient,
    event: SyncEvent,
    lostShift: string,
  ): Promise<void> {
    const row = reviewRow(event, lostShift);
    const key = { eventId: event.eventId, terminalId: event.terminalId };
    const other = await tx.syncConflict.findUnique({
      where: { eventId_terminalId: key },
      select: { reason: true },
    });
    await tx.syncConflict.upsert({
      where: { eventId_terminalId: key },
      create: row,
      update: {
        reason: `${other?.reason} ${lostShift}`,
        event: row.event,
      },
    });
  }

  /**
   * ¿Se debe aplicar el evento sin su turno? Devuelve la incidencia, o `null`
   * si no: el handler no lo admite, el evento no declara turno, el turno sí
   * está (falta otra cosa) o todavía puede llegar.
   */
  private async lostShift(
    prisma: TenantPrismaClient,
    event: SyncEvent,
    handler: SyncEventHandler,
    expired: boolean,
  ): Promise<string | null> {
    if (!handler.appliesWithoutShift) return null;
    const { shiftId } = event.payload as { shiftId?: unknown };
    if (typeof shiftId !== 'string') return null;
    const shift = await prisma.cashShift.findUnique({
      where: { id: shiftId },
      select: { id: true },
    });
    if (shift) return null;
    // Rechazada o en conflicto, la caja ya no la reenvía.
    const where = {
      terminalId: event.terminalId,
      eventType: SHIFT_OPENED,
      event: { path: ['aggregateId'], equals: shiftId },
    };
    const refused =
      (await prisma.syncRejection.findFirst({
        where,
        select: { reason: true },
      })) ??
      (await prisma.syncConflict.findFirst({
        where,
        select: { reason: true },
      }));
    if (!refused && !expired) return null;
    const why = refused
      ? `su apertura no se aplicó (${refused.reason})`
      : 'su apertura no llegó a tiempo';
    return `TURNO: se aplicó sin el turno ${shiftId}; ${why}.`;
  }

  /** ¿Otro evento, u otro envío del mismo, ya quedó registrado y no en FAILED? */
  private async registeredByAnother(
    prisma: TenantPrismaClient,
    event: SyncEvent,
  ): Promise<boolean> {
    const found = await prisma.processedEvent.findFirst({
      where: {
        OR: [
          { eventId: event.eventId, status: { not: 'FAILED' } },
          {
            terminalId: event.terminalId,
            localSeq: BigInt(event.localSeq),
            eventId: { not: event.eventId },
          },
        ],
      },
      select: { eventId: true },
    });
    return found !== null;
  }

  /**
   * P2003: falta algo de lo que depende el evento. Se registra FAILED (la fila
   * conserva la hora del primer intento) y la caja reintenta. Pasado el plazo,
   * REJECTED para revisión. Antes, si lo que falta es el turno y ya no va a
   * llegar, se aplica sin él.
   */
  private async dependencyPending(
    prisma: TenantPrismaClient,
    event: SyncEvent,
    handler: SyncEventHandler,
    error: Prisma.PrismaClientKnownRequestError | MissingDependencyError,
    lostShift: string | null,
  ): Promise<SyncEventResult> {
    const detail = `Dependencia pendiente (${foreignKeyTarget(error)})`;
    await prisma.processedEvent.createMany({
      data: [processedRow(event, 'FAILED', detail)],
      skipDuplicates: true,
    });
    const row = await prisma.processedEvent.findUnique({
      where: { eventId: event.eventId },
      select: { receivedAt: true, status: true },
    });
    const waitedMs = row ? Date.now() - row.receivedAt.getTime() : 0;
    const expired =
      row?.status === 'FAILED' && waitedMs >= this.options.dependencyGraceMs;
    if (lostShift === null) {
      const lost = await this.lostShift(prisma, event, handler, expired);
      if (lost) return this.apply(prisma, event, handler, lost);
    }
    if (expired) {
      return this.reject(
        prisma,
        event,
        'DEPENDENCY_TIMEOUT',
        `${detail}; no llegó en ${Math.round(waitedMs / 60000)} min`,
      );
    }
    this.logger.warn(`Evento ${event.eventId}: ${detail}; se reintentará`);
    return {
      eventId: event.eventId,
      status: 'FAILED',
      error: 'MISSING_DEPENDENCY',
    };
  }

  private async reject(
    prisma: TenantPrismaClient,
    event: SyncEvent,
    code: SyncErrorCode,
    detail: string,
  ): Promise<SyncEventResult> {
    this.logger.warn(`Evento ${event.eventId} rechazado (${code}): ${detail}`);
    try {
      await prisma.$transaction([
        prisma.processedEvent.createMany({
          data: [processedRow(event, 'REJECTED', code)],
          skipDuplicates: true,
        }),
        // Un FAILED anterior pasa a REJECTED; nunca se toca un APPLIED.
        prisma.processedEvent.updateMany({
          where: { eventId: event.eventId, status: 'FAILED' },
          data: { status: 'REJECTED', error: code },
        }),
        prisma.syncRejection.createMany({
          data: [reviewRow(event, `${code}: ${detail}`)],
          skipDuplicates: true,
        }),
      ]);
    } catch (error) {
      // Sin el registro, la caja no puede darlo por rechazado: que reintente.
      return this.fail(prisma, event, error);
    }
    return { eventId: event.eventId, status: 'REJECTED', error: code };
  }

  private async conflict(
    prisma: TenantPrismaClient,
    event: SyncEvent,
    code: SyncErrorCode,
    detail: string,
  ): Promise<SyncEventResult> {
    this.logger.warn(
      `Evento ${event.eventId} en conflicto (${code}): ${detail}`,
    );
    try {
      await prisma.syncConflict.createMany({
        data: [reviewRow(event, `${code}: ${detail}`)],
        skipDuplicates: true,
      });
    } catch (error) {
      if (code === 'TERMINAL_MISMATCH') {
        // `event.terminalId` lo declaró otra caja: nunca se registra un
        // ProcessedEvent a su nombre. Contaría como progreso de esa terminal
        // y la marcaría como base vieja (docs/arquitectura.md §5).
        this.logger.error(
          `No se pudo registrar el conflicto de ${event.eventId} (se reintentará): ${errorLabel(error)}`,
        );
        return {
          eventId: event.eventId,
          status: 'FAILED',
          error: 'TECHNICAL_ERROR',
        };
      }
      return this.fail(prisma, event, error);
    }
    return { eventId: event.eventId, status: 'CONFLICT', error: code };
  }

  private async fail(
    prisma: TenantPrismaClient,
    event: SyncEvent,
    error: unknown,
  ): Promise<SyncEventResult> {
    // Solo la clase y el código: el mensaje de Prisma puede traer valores del payload.
    this.logger.error(
      `Evento ${event.eventId} falló (se reintentará): ${errorLabel(error)}`,
    );
    try {
      // Solo si no existe la fila: nunca sobrescribe un APPLIED.
      await prisma.processedEvent.createMany({
        data: [processedRow(event, 'FAILED', 'TECHNICAL_ERROR')],
        skipDuplicates: true,
      });
    } catch (recordError) {
      this.logger.error(
        `No se pudo registrar el FAILED de ${event.eventId}: ${errorLabel(recordError)}`,
      );
    }
    return {
      eventId: event.eventId,
      status: 'FAILED',
      error: 'TECHNICAL_ERROR',
    };
  }

  /**
   * Estado técnico de la caja para appAdmin: última sincronización, versión,
   * desfase de reloj (deviceSentAt contra la hora del servidor) y la mayor
   * localSeq confirmada. Es bitácora técnica, no un hecho; si falla, el lote
   * no se pierde.
   */
  private async recordDeviceState(
    prisma: TenantPrismaClient,
    request: SyncPushRequest,
    events: readonly SyncEvent[],
    results: readonly SyncEventResult[],
    serverTime: Date,
  ): Promise<void> {
    const sentAt = Date.parse(request.deviceSentAt);
    const clockSkewMs = Number.isNaN(sentAt)
      ? null
      : sentAt - serverTime.getTime();
    const confirmed = events
      .filter(
        (_, i) =>
          results[i]?.status === 'APPLIED' || results[i]?.status === 'REJECTED',
      )
      .map((e) => e.localSeq);
    const lastPushedSeq =
      confirmed.length > 0 ? BigInt(Math.max(...confirmed)) : undefined;
    const data = {
      lastSyncAt: serverTime,
      appVersion: request.appVersion,
      protocolVersion: request.protocolVersion,
      clockSkewMs,
    };
    try {
      await prisma.deviceSyncState.upsert({
        where: { terminalId: request.terminalId },
        create: {
          terminalId: request.terminalId,
          ...data,
          lastPushedSeq: lastPushedSeq ?? 0n,
        },
        update: lastPushedSeq === undefined ? data : { ...data, lastPushedSeq },
      });
    } catch (error) {
      this.logger.warn(
        `No se pudo actualizar DeviceSyncState de ${request.terminalId}: ${errorLabel(error)}`,
      );
    }
  }
}

function processedRow(
  event: SyncEvent,
  status: 'REJECTED' | 'FAILED',
  error: string,
) {
  return {
    eventId: event.eventId,
    terminalId: event.terminalId,
    localSeq: BigInt(event.localSeq),
    eventType: event.eventType,
    status,
    error,
  };
}

function reviewRow(event: SyncEvent, reason: string) {
  return {
    eventId: event.eventId,
    terminalId: event.terminalId,
    localSeq: BigInt(event.localSeq),
    eventType: event.eventType,
    reason,
    event: event as unknown as Prisma.InputJsonValue,
  };
}

/**
 * SQLSTATE de un error de SQL directo (`$executeRaw`/`$queryRaw`): Prisma los
 * envuelve todos en `P2010` y deja el código de Postgres en
 * `meta.driverAdapterError.cause.originalCode`. `null` si no es ese caso.
 */
export function rawSqlState(error: unknown): string | null {
  if (!isKnownError(error, 'P2010')) return null;
  const meta = error.meta as
    { driverAdapterError?: { cause?: { originalCode?: unknown } } } | undefined;
  const code = meta?.driverAdapterError?.cause?.originalCode;
  return typeof code === 'string' ? code : null;
}

/**
 * Interbloqueo (`40P01`) o fallo de serialización (`40001`): Postgres deshizo
 * la transacción entera y repetirla es seguro. Llega como `P2034` desde las
 * consultas de Prisma y como `P2010` desde el SQL directo.
 */
export function isWriteConflict(error: unknown): boolean {
  if (isKnownError(error, 'P2034')) return true;
  const state = rawSqlState(error);
  return state === '40001' || state === '40P01';
}

function isKnownError(
  error: unknown,
  code: string,
): error is Prisma.PrismaClientKnownRequestError {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError && error.code === code
  );
}

/** Clase y código del error, sin su mensaje (puede traer datos del payload). */
function errorLabel(error: unknown): string {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return `${error.name} ${error.code}`;
  }
  return error instanceof Error ? error.name : typeof error;
}

/** Campos o restricción de la llave única que chocó (solo para el servidor). */
function uniqueTarget(error: Prisma.PrismaClientKnownRequestError): string {
  const meta = error.meta as Record<string, unknown> | undefined;
  const target =
    meta?.['target'] ??
    (
      meta?.['driverAdapterError'] as
        { cause?: { constraint?: unknown } } | undefined
    )?.cause?.constraint;
  return target ? JSON.stringify(target) : 'desconocida';
}

function foreignKeyTarget(
  error: Prisma.PrismaClientKnownRequestError | MissingDependencyError,
): string {
  if (error instanceof MissingDependencyError) return error.message;
  const meta = error.meta as Record<string, unknown> | undefined;
  const adapter = meta?.['driverAdapterError'] as
    { cause?: { constraint?: unknown } } | undefined;
  return String(
    meta?.['field_name'] ??
      meta?.['constraint'] ??
      adapter?.cause?.constraint ??
      'desconocida',
  );
}
