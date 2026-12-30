// Pruebas de integración de syncPush contra la base real del cliente de prueba
// (Neon). Cubren los casos de la skill nuevo-evento-sync, paso 3, y las
// decisiones del 1 dic 2026 (dependencia pendiente y consecutivo repetido).
// Se saltan si no hay TENANT_DATABASE_URL (por ejemplo en el CI, sin secretos).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  EnvSingleTenantResolver,
  POC_TENANT_ID,
  TenantPrismaService,
  type TenantPrismaClient,
  TERMINAL_MISMATCH_REASON_PREFIX,
} from '@mt-pos/backend-tenancy';
import { newId } from '@mt-pos/shared-domain';
import type { SyncEvent, SyncPushRequest } from '@mt-pos/shared-contracts';
import type { ClsService } from 'nestjs-cls';
import {
  POC_IDS,
  POC_TAX_IDS,
  createTerminal,
  saleCompletedEvent,
  seedReferenceData,
  seedTaxedProducts,
  type PocTerminal,
} from '../testing/poc-fixtures';
import type { SyncEventHandler } from './event-handler';
import { CashMovementRecordedHandler } from './handlers/cash-movement-recorded.handler';
import {
  ShiftClosedHandler,
  ShiftOpenedHandler,
} from './handlers/cash-shift.handlers';
import { DrawerOpenedHandler } from './handlers/drawer-opened.handler';
import { SaleCompletedHandler } from './handlers/sale-completed.handler';
import { SyncPushService } from './sync-push.service';

const envFile = join(import.meta.dirname, '../../../../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
const hasDatabase = Boolean(process.env['TENANT_DATABASE_URL']);

type Payload = Record<string, unknown>;
const payloadOf = (e: SyncEvent) => e.payload as Payload;
const withPayload = (e: SyncEvent, patch: Payload): SyncEvent => ({
  ...e,
  payload: { ...payloadOf(e), ...patch } as SyncEvent['payload'],
});

describe.skipIf(!hasDatabase)('syncPush contra la base real', () => {
  const cls = { get: () => POC_TENANT_ID } as unknown as ClsService;
  const tenantPrisma = new TenantPrismaService(
    cls,
    new EnvSingleTenantResolver(process.env),
  );
  let prisma: TenantPrismaClient;
  let service: SyncPushService;

  const batch = (
    terminal: PocTerminal,
    events: SyncEvent[],
  ): SyncPushRequest => ({
    terminalId: terminal.terminalId,
    deviceSentAt: new Date().toISOString(),
    appVersion: 'test',
    protocolVersion: 1,
    events,
  });
  const salesOf = (event: SyncEvent) =>
    prisma.sale.count({ where: { id: event.aggregateId } });
  const statusOf = async (s: SyncPushService, t: PocTerminal, e: SyncEvent) =>
    (await s.push(batch(t, [e]))).results[0];

  beforeAll(async () => {
    prisma = await tenantPrisma.client();
    await seedReferenceData(prisma);
    await seedTaxedProducts(prisma);
    service = new SyncPushService(tenantPrisma, [
      new SaleCompletedHandler(),
      new DrawerOpenedHandler(),
      new ShiftOpenedHandler(),
      new ShiftClosedHandler(),
      new CashMovementRecordedHandler(),
    ]);
  });

  afterAll(() => tenantPrisma.onModuleDestroy());

  it('aplica una venta nueva: venta, línea, pago, movimiento de inventario y documento fiscal', async () => {
    const terminal = await createTerminal(prisma, 'Caja prueba 1');
    const event = saleCompletedEvent(terminal, 1, 1);
    const response = await service.push(batch(terminal, [event]));

    expect(response.results).toEqual([
      { eventId: event.eventId, status: 'APPLIED' },
    ]);
    expect(response.serverProtocolMin).toBe(1);
    const sale = await prisma.sale.findUniqueOrThrow({
      where: { id: event.aggregateId },
      include: { lines: true, payments: true, fiscalDocuments: true },
    });
    expect(sale.localSeq).toBe(1n);
    expect(sale.lines).toHaveLength(1);
    expect(sale.payments).toHaveLength(1);
    expect(sale.fiscalDocuments[0]).toMatchObject({
      prefix: terminal.prefix,
      number: 1,
    });
    const movements = await prisma.inventoryMovement.findMany({
      where: { sourceId: event.aggregateId },
      select: { quantity: true },
    });
    expect(
      movements.map((m: { quantity: { toString(): string } }) =>
        m.quantity.toString(),
      ),
    ).toEqual(['-1']);
    // Estado técnico de la caja para appAdmin.
    await expect(
      prisma.deviceSyncState.findUnique({
        where: { terminalId: terminal.terminalId },
      }),
    ).resolves.toMatchObject({ lastPushedSeq: 1n, appVersion: 'test' });
  });

  it('una apertura del cajón sin turno se guarda una sola vez, aunque llegue dos a la vez', async () => {
    const terminal = await createTerminal(prisma, 'Caja prueba cajón');
    const openingId = newId();
    const event: SyncEvent = {
      eventId: newId(),
      terminalId: terminal.terminalId,
      localSeq: 1,
      eventType: 'DrawerOpened',
      aggregateType: 'CashMovement',
      aggregateId: openingId,
      payload: {
        openingId,
        userId: newId(),
        shiftId: null,
        reason: 'OTHER',
        note: 'Moneda atascada',
      },
      protocolVersion: 1,
      occurredAt: new Date().toISOString(),
    };
    const responses = await Promise.all([
      service.push(batch(terminal, [event])),
      service.push(batch(terminal, [event])),
    ]);
    expect(responses.map((r) => r.results[0]?.status)).toEqual([
      'APPLIED',
      'APPLIED',
    ]);
    await expect(
      prisma.cashMovement.findMany({
        where: { terminalId: terminal.terminalId },
      }),
    ).resolves.toMatchObject([
      {
        id: openingId,
        shiftId: null,
        type: 'DRAWER_OPEN_NO_SALE',
        reason: 'OTHER: Moneda atascada',
      },
    ]);
  });

  it('un turno completo: espera su apertura, guarda el arqueo y cierra una sola vez', async () => {
    const terminal = await createTerminal(prisma, 'Caja prueba turno');
    const shiftId = newId();
    const shiftEvent = (
      localSeq: number,
      eventType: string,
      payload: object,
    ): SyncEvent => ({
      eventId: newId(),
      terminalId: terminal.terminalId,
      localSeq,
      eventType,
      aggregateType: 'CashShift',
      aggregateId: shiftId,
      payload: { shiftId, ...payload },
      protocolVersion: 1,
      occurredAt: new Date().toISOString(),
    });
    const opened = shiftEvent(1, 'ShiftOpened', {
      openedBy: POC_IDS.cashierId,
      openingCash: '100000.00',
    });
    const closing = () => ({
      closedBy: POC_IDS.cashierId,
      notes: 'Faltó sencillo',
      counts: [
        {
          id: newId(),
          paymentMethodId: POC_IDS.paymentMethodId,
          expected: '100000.00',
          counted: '99500.00',
          difference: '-500.00',
          denominations: { '50000': 1, '500': 99 },
        },
      ],
    });
    const closed = shiftEvent(2, 'ShiftClosed', closing());
    // El cierre llega antes que la apertura: espera, no se pierde.
    expect(await statusOf(service, terminal, closed)).toMatchObject({
      status: 'FAILED',
      error: 'MISSING_DEPENDENCY',
    });
    const responses = await Promise.all([
      service.push(batch(terminal, [opened, closed])),
      service.push(batch(terminal, [opened, closed])),
    ]);
    expect(responses.flatMap((r) => r.results.map((x) => x.status))).toEqual(
      Array(4).fill('APPLIED'),
    );
    await expect(
      prisma.cashShift.findUniqueOrThrow({
        where: { id: shiftId },
        include: { counts: true },
      }),
    ).resolves.toMatchObject({
      status: 'CLOSED',
      openedBy: POC_IDS.cashierId,
      closedBy: POC_IDS.cashierId,
      closedAt: new Date(closed.occurredAt),
      notes: 'Faltó sencillo',
      counts: [{ denominations: { '50000': 1, '500': 99 } }],
    });
    // Otro cierre del mismo turno no pasa por encima del primero.
    const again = shiftEvent(3, 'ShiftClosed', closing());
    expect((await statusOf(service, terminal, again))?.status).toBe('REJECTED');
    await expect(
      prisma.cashShiftCount.count({ where: { shiftId } }),
    ).resolves.toBe(1);
  });

  it('una salida de efectivo espera su turno, se guarda una sola vez y, si el turno no llega, queda con incidencia', async () => {
    const terminal = await createTerminal(prisma, 'Caja prueba efectivo');
    const shiftId = newId();
    const event = (
      localSeq: number,
      eventType: string,
      aggregateId: string,
      payload: object,
    ): SyncEvent => ({
      eventId: newId(),
      terminalId: terminal.terminalId,
      localSeq,
      eventType,
      aggregateType: eventType === 'ShiftOpened' ? 'CashShift' : 'CashMovement',
      aggregateId,
      payload: payload as SyncEvent['payload'],
      protocolVersion: 1,
      occurredAt: new Date().toISOString(),
    });
    const moved = (localSeq: number, inShift: string) => {
      const movementId = newId();
      return event(localSeq, 'CashMovementRecorded', movementId, {
        movementId,
        shiftId: inShift,
        userId: POC_IDS.cashierId,
        type: 'CASH_OUT',
        amount: '12000.50',
        reason: 'EXPENSE',
        note: 'Bolsas',
      });
    };
    const opened = event(1, 'ShiftOpened', shiftId, {
      shiftId,
      openedBy: POC_IDS.cashierId,
      openingCash: '0.00',
    });
    const out = moved(2, shiftId);
    expect(await statusOf(service, terminal, out)).toMatchObject({
      status: 'FAILED',
      error: 'MISSING_DEPENDENCY',
    });
    const responses = await Promise.all([
      service.push(batch(terminal, [opened, out])),
      service.push(batch(terminal, [opened, out])),
    ]);
    expect(responses.flatMap((r) => r.results.map((x) => x.status))).toEqual(
      Array(4).fill('APPLIED'),
    );

    // El turno se cierra y, desde una copia restaurada, llega otro movimiento.
    const closed = {
      ...event(4, 'ShiftClosed', shiftId, {
        shiftId,
        closedBy: POC_IDS.cashierId,
        notes: null,
        counts: [],
      }),
      aggregateType: 'CashShift',
    };
    const late = {
      ...moved(5, shiftId),
      occurredAt: new Date(Date.parse(closed.occurredAt) + 1000).toISOString(),
    };
    expect((await statusOf(service, terminal, closed))?.status).toBe('APPLIED');
    expect((await statusOf(service, terminal, late))?.status).toBe('APPLIED');

    const lost = {
      ...moved(3, newId()),
      occurredAt: new Date(Date.parse(late.occurredAt) + 1000).toISOString(),
    };
    const expired = new SyncPushService(
      tenantPrisma,
      [new CashMovementRecordedHandler()],
      { dependencyGraceMs: 0 },
    );
    expect((await statusOf(expired, terminal, lost))?.status).toBe('APPLIED');
    await expect(
      prisma.syncConflict.findMany({
        where: { terminalId: terminal.terminalId },
        orderBy: { localSeq: 'asc' },
        select: { eventId: true, reason: true },
      }),
    ).resolves.toEqual([
      {
        eventId: lost.eventId,
        reason: expect.stringContaining('sin el turno'),
      },
      {
        eventId: late.eventId,
        reason: expect.stringContaining('posterior al cierre'),
      },
    ]);

    const rows = await prisma.cashMovement.findMany({
      where: { terminalId: terminal.terminalId },
      orderBy: { occurredAt: 'asc' },
    });
    expect(
      rows.map((r) => [r.id, r.shiftId, r.type, r.amount.toFixed(2), r.reason]),
    ).toEqual([
      [out.aggregateId, shiftId, 'CASH_OUT', '12000.50', 'EXPENSE: Bolsas'],
      [late.aggregateId, shiftId, 'CASH_OUT', '12000.50', 'EXPENSE: Bolsas'],
      [lost.aggregateId, null, 'CASH_OUT', '12000.50', 'EXPENSE: Bolsas'],
    ]);
  });

  it('el mismo eventId dos veces se aplica una sola vez', async () => {
    const terminal = await createTerminal(prisma, 'Caja prueba 2');
    const event = saleCompletedEvent(terminal, 1, 1);
    await service.push(batch(terminal, [event]));
    expect((await statusOf(service, terminal, event))?.status).toBe('APPLIED');
    expect(await salesOf(event)).toBe(1);
  });

  it('un duplicado se responde con lo guardado aunque su tipo ya no tenga soporte', async () => {
    const terminal = await createTerminal(prisma, 'Caja prueba 2b');
    const event = saleCompletedEvent(terminal, 1, 1);
    await service.push(batch(terminal, [event]));
    const withoutSupport = new SyncPushService(tenantPrisma, []);
    expect(await statusOf(withoutSupport, terminal, event)).toEqual({
      eventId: event.eventId,
      status: 'APPLIED',
    });
  });

  it('dos envíos simultáneos del mismo evento aplican una sola vez', async () => {
    const terminal = await createTerminal(prisma, 'Caja prueba 3');
    const event = saleCompletedEvent(terminal, 1, 1);
    const [a, b] = await Promise.all([
      service.push(batch(terminal, [event])),
      service.push(batch(terminal, [event])),
    ]);
    expect([a.results[0]?.status, b.results[0]?.status]).toEqual([
      'APPLIED',
      'APPLIED',
    ]);
    expect(await salesOf(event)).toBe(1);
  });

  it('misma (terminalId, localSeq) con otro eventId: CONFLICT, guardado para revisión', async () => {
    const terminal = await createTerminal(prisma, 'Caja prueba 4');
    const first = saleCompletedEvent(terminal, 1, 1);
    const reused = saleCompletedEvent(terminal, 1, 2); // la caja reinició local_seq
    await service.push(batch(terminal, [first]));

    expect(await statusOf(service, terminal, reused)).toMatchObject({
      status: 'CONFLICT',
      error: 'LOCAL_SEQ_REUSED',
    });
    expect(await salesOf(reused)).toBe(0);
    await service.push(batch(terminal, [reused])); // reenviarlo no duplica
    await expect(
      prisma.syncConflict.count({ where: { eventId: reused.eventId } }),
    ).resolves.toBe(1);
  });

  it('el mismo eventId desde otra terminal es CONFLICT', async () => {
    const original = await createTerminal(prisma, 'Caja prueba 5');
    const clone = await createTerminal(prisma, 'Caja clonada');
    const event = saleCompletedEvent(original, 1, 1);
    await service.push(batch(original, [event]));
    const cloned = { ...event, terminalId: clone.terminalId };

    expect(await statusOf(service, clone, cloned)).toMatchObject({
      status: 'CONFLICT',
      error: 'EVENT_FROM_OTHER_TERMINAL',
    });
    expect(await salesOf(event)).toBe(1);
  });

  it('una venta cuyo saleId ya llegó con otro evento es CONFLICT SALE_ID_EXISTS, sin escribir nada', async () => {
    const terminal = await createTerminal(prisma, 'Caja prueba saleId');
    const first = saleCompletedEvent(terminal, 1, 1);
    // La caja con la base cambiada repite el cobro con el mismo saleId: otro
    // evento, otro local_seq y otro consecutivo.
    const repeated = saleCompletedEvent(terminal, 2, 2);
    const again: SyncEvent = {
      ...withPayload(repeated, { saleId: first.aggregateId }),
      aggregateId: first.aggregateId,
    };
    await service.push(batch(terminal, [first]));

    expect(await statusOf(service, terminal, again)).toEqual({
      eventId: again.eventId,
      status: 'CONFLICT',
      error: 'SALE_ID_EXISTS',
    });
    expect(await salesOf(first)).toBe(1);
    await expect(
      prisma.fiscalDocument.count({
        where: { prefix: terminal.prefix, number: 2 },
      }),
    ).resolves.toBe(0);
    await expect(
      prisma.processedEvent.count({ where: { eventId: again.eventId } }),
    ).resolves.toBe(0);
    const conflict = await prisma.syncConflict.findFirstOrThrow({
      where: { eventId: again.eventId },
    });
    expect(conflict.reason).toContain('SALE_ID_EXISTS');
    expect(conflict.reason).toContain(terminal.terminalId);
  });

  it('dos eventos simultáneos con el mismo saleId: uno se aplica y el otro es SALE_ID_EXISTS', async () => {
    const terminal = await createTerminal(prisma, 'Caja prueba saleId 2');
    const a = saleCompletedEvent(terminal, 1, 1);
    const b0 = saleCompletedEvent(terminal, 2, 2);
    const b: SyncEvent = {
      ...withPayload(b0, { saleId: a.aggregateId }),
      aggregateId: a.aggregateId,
    };
    const [ra, rb] = await Promise.all([
      statusOf(service, terminal, a),
      statusOf(service, terminal, b),
    ]);
    expect([ra?.status, rb?.status].sort()).toEqual(['APPLIED', 'CONFLICT']);
    expect([ra?.error, rb?.error]).toContain('SALE_ID_EXISTS');
    expect(await salesOf(a)).toBe(1);
  });

  it('un evento de otra terminal dentro del lote es CONFLICT', async () => {
    const terminal = await createTerminal(prisma, 'Caja prueba 6');
    const other = await createTerminal(prisma, 'Caja prueba 6b');
    const event = saleCompletedEvent(other, 1, 1);
    expect(await statusOf(service, terminal, event)).toMatchObject({
      status: 'CONFLICT',
      error: 'TERMINAL_MISMATCH',
    });
    expect(await salesOf(event)).toBe(0);
    // Al emparejar, `TerminalProgress` excluye estos conflictos por el inicio
    // de `reason`: si el formato cambia, una caja legítima quedaría rechazada
    // como base vieja (revisión del PR #29).
    const conflicts = await prisma.syncConflict.findMany({
      where: { eventId: event.eventId },
      select: { reason: true },
    });
    expect(conflicts.length).toBeGreaterThan(0);
    for (const { reason } of conflicts) {
      expect(reason.startsWith(`${TERMINAL_MISMATCH_REASON_PREFIX}:`)).toBe(
        true,
      );
    }
  });

  it('la cantidad de un movimiento de venta es negativa y de a lo sumo 4 decimales', async () => {
    const terminal = await createTerminal(prisma, 'Caja prueba cantidades');
    const withQuantity = (seq: number, quantity: string): SyncEvent => {
      const event = saleCompletedEvent(terminal, seq, seq);
      const payload = event.payload as {
        inventoryMovements: Record<string, unknown>[];
      };
      return {
        ...event,
        payload: {
          ...payload,
          inventoryMovements: payload.inventoryMovements.map((m) => ({
            ...m,
            quantity,
          })),
        },
      } as SyncEvent;
    };
    const response = await service.push(
      batch(terminal, [
        withQuantity(1, '-1.0000'),
        withQuantity(2, '1'), // subiría el stock
        withQuantity(3, '-0.0000'),
        withQuantity(4, '-1.00005'), // Postgres la redondearía
      ]),
    );
    expect(response.results.map((r) => r.error ?? r.status)).toEqual([
      'APPLIED',
      'INVALID_PAYLOAD',
      'INVALID_PAYLOAD',
      'INVALID_PAYLOAD',
    ]);
  });

  it('consecutivo repetido: la venta y el inventario se aplican; el documento fiscal queda como incidencia', async () => {
    const terminal = await createTerminal(prisma, 'Caja prueba 7');
    const first = saleCompletedEvent(terminal, 1, 1);
    const repeated = saleCompletedEvent(terminal, 2, 1); // mismo prefijo y número
    const response = await service.push(batch(terminal, [first, repeated]));

    expect(response.results.map((r) => r.status)).toEqual([
      'APPLIED',
      'APPLIED',
    ]);
    expect(await salesOf(repeated)).toBe(1);
    await expect(
      prisma.inventoryMovement.count({
        where: { sourceId: repeated.aggregateId },
      }),
    ).resolves.toBe(1);
    await expect(
      prisma.fiscalDocument.count({
        where: { prefix: terminal.prefix, number: 1 },
      }),
    ).resolves.toBe(1);
    const incident = await prisma.syncConflict.findFirstOrThrow({
      where: { eventId: repeated.eventId },
    });
    expect(incident.reason).toContain('consecutivo repetido');
  });

  it('dependencia pendiente (turno que aún no llega): FAILED y se aplica cuando llega', async () => {
    const terminal = await createTerminal(prisma, 'Caja prueba 8');
    const shiftId = newId();
    const event = withPayload(saleCompletedEvent(terminal, 1, 1), { shiftId });

    expect(await statusOf(service, terminal, event)).toMatchObject({
      status: 'FAILED',
      error: 'MISSING_DEPENDENCY',
    });
    expect(await salesOf(event)).toBe(0);

    // Llega el turno (en la caja real, por su evento ShiftOpened).
    await prisma.cashShift.create({
      data: {
        id: shiftId,
        terminalId: terminal.terminalId,
        openedBy: POC_IDS.cashierId,
        openedAt: new Date(),
        openingCash: '100000',
      },
    });
    expect((await statusOf(service, terminal, event))?.status).toBe('APPLIED');
    expect(await salesOf(event)).toBe(1);
  });

  it('dependencia que no llega a tiempo: REJECTED para revisión', async () => {
    const terminal = await createTerminal(prisma, 'Caja prueba 8b');
    // Además del turno falta el medio de pago: quitar el turno no basta.
    const sale = saleCompletedEvent(terminal, 1, 1);
    const [payment] = payloadOf(sale)['payments'] as Payload[];
    const event = withPayload(sale, {
      shiftId: newId(),
      payments: [{ ...payment, paymentMethodId: newId() }],
    });
    const noGrace = new SyncPushService(
      tenantPrisma,
      [new SaleCompletedHandler()],
      { dependencyGraceMs: 0 },
    );
    expect(await statusOf(noGrace, terminal, event)).toMatchObject({
      status: 'REJECTED',
      error: 'DEPENDENCY_TIMEOUT',
    });
    await expect(
      prisma.syncRejection.count({ where: { eventId: event.eventId } }),
    ).resolves.toBe(1);
    await expect(
      prisma.syncConflict.count({ where: { eventId: event.eventId } }),
    ).resolves.toBe(0);
    expect(await salesOf(event)).toBe(0);
  });

  describe('turno que no se aplicó: la venta no se pierde', () => {
    const drawerOpened = (
      terminal: PocTerminal,
      localSeq: number,
      shiftId: string,
    ): SyncEvent => {
      const openingId = newId();
      return {
        eventId: newId(),
        terminalId: terminal.terminalId,
        localSeq,
        eventType: 'DrawerOpened',
        aggregateType: 'CashMovement',
        aggregateId: openingId,
        payload: {
          openingId,
          userId: newId(),
          shiftId,
          reason: 'GIVE_CHANGE',
          note: null,
        },
        protocolVersion: 1,
        occurredAt: new Date().toISOString(),
      };
    };
    const shiftOpened = (
      terminal: PocTerminal,
      localSeq: number,
      shiftId: string,
    ): SyncEvent => ({
      eventId: newId(),
      terminalId: terminal.terminalId,
      localSeq,
      eventType: 'ShiftOpened',
      aggregateType: 'CashShift',
      aggregateId: shiftId,
      payload: {
        shiftId,
        openedBy: POC_IDS.cashierId,
        openingCash: '0.00',
      },
      protocolVersion: 1,
      occurredAt: new Date().toISOString(),
    });
    const incidentsOf = (e: SyncEvent) =>
      prisma.syncConflict.findMany({ where: { eventId: e.eventId } });

    it('vencido el plazo se aplica sin turno, con una incidencia que guarda el declarado', async () => {
      const terminal = await createTerminal(prisma, 'Caja turno perdido');
      const shiftId = newId();
      const first = withPayload(saleCompletedEvent(terminal, 1, 1), {
        shiftId,
      });
      // El mismo consecutivo: las dos incidencias quedan en la misma fila.
      const repeated = withPayload(saleCompletedEvent(terminal, 2, 1), {
        shiftId,
      });
      const opening = drawerOpened(terminal, 3, shiftId);
      const events = [first, repeated, opening];
      const pending = await service.push(batch(terminal, events));
      expect(pending.results.map((r) => r.error)).toEqual(
        Array(3).fill('MISSING_DEPENDENCY'),
      );

      const expired = new SyncPushService(
        tenantPrisma,
        [new SaleCompletedHandler(), new DrawerOpenedHandler()],
        { dependencyGraceMs: 0 },
      );
      for (const push of [1, 2]) {
        const done = await expired.push(batch(terminal, events));
        expect(
          done.results.map((r) => r.status),
          `envío ${push}`,
        ).toEqual(Array(3).fill('APPLIED'));
      }
      await expect(
        prisma.sale.findMany({
          where: { terminalId: terminal.terminalId },
          select: { shiftId: true },
        }),
      ).resolves.toEqual([{ shiftId: null }, { shiftId: null }]);
      await expect(
        prisma.inventoryMovement.count({
          where: { terminalId: terminal.terminalId },
        }),
      ).resolves.toBe(2);
      await expect(
        prisma.cashMovement.findUniqueOrThrow({
          where: { id: opening.aggregateId },
        }),
      ).resolves.toMatchObject({ shiftId: null });
      for (const e of events) {
        const [incident, ...others] = await incidentsOf(e);
        expect(others).toEqual([]);
        expect(incident?.reason).toContain(`sin el turno ${shiftId}`);
        expect(incident?.event).toMatchObject({ payload: { shiftId } });
      }
      expect((await incidentsOf(repeated))[0]?.reason).toContain(
        'consecutivo repetido',
      );
      await expect(
        prisma.syncRejection.count({
          where: { terminalId: terminal.terminalId },
        }),
      ).resolves.toBe(0);
    });

    it('réplica vieja que rechazó la apertura: la venta se aplica enseguida', async () => {
      const terminal = await createTerminal(prisma, 'Caja réplica vieja');
      const shiftId = newId();
      const oldReplica = new SyncPushService(tenantPrisma, []);
      expect(
        await statusOf(oldReplica, terminal, shiftOpened(terminal, 1, shiftId)),
      ).toMatchObject({ error: 'UNSUPPORTED_EVENT_TYPE' });
      const sale = withPayload(saleCompletedEvent(terminal, 2, 1), { shiftId });
      expect((await statusOf(service, terminal, sale))?.status).toBe('APPLIED');
      expect((await incidentsOf(sale))[0]?.reason).toContain(
        'UNSUPPORTED_EVENT_TYPE',
      );
    });

    it('base restaurada, apertura con local_seq repetido: la venta siguiente se aplica', async () => {
      const terminal = await createTerminal(prisma, 'Caja restaurada');
      await service.push(batch(terminal, [saleCompletedEvent(terminal, 1, 1)]));
      const shiftId = newId();
      const opened = shiftOpened(terminal, 1, shiftId);
      const sale = withPayload(saleCompletedEvent(terminal, 2, 2), { shiftId });
      const { results } = await service.push(batch(terminal, [opened, sale]));
      expect(results).toMatchObject([
        { status: 'CONFLICT', error: 'LOCAL_SEQ_REUSED' },
        { status: 'APPLIED' },
      ]);
      expect((await incidentsOf(sale))[0]?.reason).toContain(
        'LOCAL_SEQ_REUSED',
      );
    });
  });

  it('guarda la copia del impuesto con su clase y su código DIAN; sin ellos (caja anterior), nulos', async (ctx) => {
    // La columna llega con 20261212160000_sale_line_tax_dian_code: sin ella
    // (Neon antes de aplicarla) la prueba se salta.
    const [column] = await prisma.$queryRaw<{ n: bigint }[]>`
      SELECT COUNT(*) AS n FROM information_schema.columns
       WHERE table_name = 'SaleLineTax' AND column_name = 'dianTaxCode'`;
    if ((column?.n ?? 0n) === 0n) {
      console.warn(
        'syncPush: se salta la prueba de impuestos; falta aplicar la migración 20261212160000_sale_line_tax_dian_code.',
      );
      ctx.skip();
    }
    const terminal = await createTerminal(prisma, 'Caja prueba impuestos');
    const taxedLine = (
      event: SyncEvent,
      tax: Record<string, unknown>,
    ): SyncEvent => {
      const [line] = payloadOf(event)['lines'] as Payload[];
      return withPayload(event, {
        subtotal: '2000.00',
        taxTotal: '380.00',
        total: '2380.00',
        lines: [
          {
            ...line,
            unitPrice: '2380.00',
            subtotal: '2000.00',
            taxTotal: '380.00',
            total: '2380.00',
            taxes: [
              {
                id: newId(),
                taxId: POC_TAX_IDS.ivaTaxId,
                rate: '19.0000',
                amountPerUnit: null,
                base: '2000.00',
                taxableUnits: null,
                amount: '380.00',
                ...tax,
              },
            ],
          },
        ],
      });
    };
    const current = taxedLine(saleCompletedEvent(terminal, 1, 1), {
      kind: 'VAT',
      dianTaxCode: '01',
    });
    const older = taxedLine(saleCompletedEvent(terminal, 2, 2), {});
    const unknown = taxedLine(saleCompletedEvent(terminal, 3, 3), {
      kind: 'FUTURO',
    });
    const response = await service.push(
      batch(terminal, [current, older, unknown]),
    );

    expect(response.results.map((r) => r.error ?? r.status)).toEqual([
      'APPLIED',
      'APPLIED',
      'INVALID_PAYLOAD',
    ]);
    const copies = await prisma.saleLineTax.findMany({
      where: {
        line: { saleId: { in: [current.aggregateId, older.aggregateId] } },
      },
      select: {
        kind: true,
        dianTaxCode: true,
        amount: true,
        line: { select: { saleId: true } },
      },
    });
    const bySale = new Map(copies.map((c) => [c.line.saleId, c]));
    expect(bySale.get(current.aggregateId)).toMatchObject({
      kind: 'VAT',
      dianTaxCode: '01',
    });
    expect(bySale.get(older.aggregateId)).toMatchObject({
      kind: null,
      dianTaxCode: null,
    });
  });

  it('impuestos: guarda la copia completa de la tarifa; lo que no cuadra se aplica con incidencia; lo imposible se rechaza', async (ctx) => {
    // Las columnas llegan con 20261219150000_sale_line_tax_rate_copy.
    const [column] = await prisma.$queryRaw<{ n: bigint }[]>`
      SELECT COUNT(*) AS n FROM information_schema.columns
       WHERE table_name = 'SaleLineTax' AND column_name = 'rateId'`;
    if ((column?.n ?? 0n) === 0n) {
      console.warn(
        'syncPush: se salta la prueba de auditoría de impuestos; falta aplicar la migración 20261219150000_sale_line_tax_rate_copy.',
      );
      ctx.skip();
    }
    const terminal = await createTerminal(prisma, 'Caja prueba auditoría');
    const ivaSale = (
      event: SyncEvent,
      tax: Record<string, unknown>,
      lineTaxTotal = '380.00',
    ): SyncEvent => {
      const [line] = payloadOf(event)['lines'] as Payload[];
      return withPayload(event, {
        subtotal: '2000.00',
        taxTotal: lineTaxTotal,
        total: '2380.00',
        lines: [
          {
            ...line,
            unitPrice: '2380.00',
            subtotal: '2000.00',
            taxTotal: lineTaxTotal,
            total: '2380.00',
            taxes: [
              {
                id: newId(),
                taxId: POC_TAX_IDS.ivaTaxId,
                rate: '19.0000',
                amountPerUnit: null,
                base: '2000.00',
                taxableUnits: null,
                amount: '380.00',
                kind: 'VAT',
                dianTaxCode: '01',
                rateId: POC_TAX_IDS.iva19RateId,
                calculation: 'PERCENT',
                unitBasis: null,
                ...tax,
              },
            ],
          },
        ],
      });
    };
    const clean = ivaSale(saleCompletedEvent(terminal, 1, 1), {});
    // Caja con un error: código DIAN del INC, tarifa 16 sobre la versión del
    // 19 %, y el impuesto (370) no suma el taxTotal de la línea (380).
    const odd = ivaSale(saleCompletedEvent(terminal, 2, 2), {
      dianTaxCode: '22',
      rate: '16.0000',
      amount: '370.00',
    });
    const negative = ivaSale(saleCompletedEvent(terminal, 3, 3), {
      amount: '-380.00',
    });
    const tooPrecise = ivaSale(saleCompletedEvent(terminal, 4, 4), {
      amount: '380.005',
    });
    // Tarifa cargada con unidad "" en vez de NULL: la caja la copia tal cual.
    const emptyUnit = ivaSale(saleCompletedEvent(terminal, 5, 5), {
      unitBasis: '',
    });
    const response = await service.push(
      batch(terminal, [clean, odd, negative, tooPrecise, emptyUnit]),
    );

    expect(response.results.map((r) => r.error ?? r.status)).toEqual([
      'APPLIED',
      'APPLIED',
      'INVALID_PAYLOAD',
      'INVALID_PAYLOAD',
      'APPLIED',
    ]);
    await expect(
      prisma.syncConflict.findFirstOrThrow({
        where: { eventId: emptyUnit.eventId },
      }),
    ).resolves.toMatchObject({
      reason: expect.stringContaining('unidad vacía'),
    });
    await expect(
      prisma.saleLineTax.findFirstOrThrow({
        where: { line: { saleId: clean.aggregateId } },
        select: { rateId: true, calculation: true, unitBasis: true },
      }),
    ).resolves.toEqual({
      rateId: POC_TAX_IDS.iva19RateId,
      calculation: 'PERCENT',
      unitBasis: null,
    });
    await expect(
      prisma.syncConflict.count({ where: { eventId: clean.eventId } }),
    ).resolves.toBe(0);

    // La venta ocurrió: se aplica igual, con su documento fiscal.
    expect(await salesOf(odd)).toBe(1);
    const incident = await prisma.syncConflict.findFirstOrThrow({
      where: { eventId: odd.eventId },
    });
    expect(incident.reason).toContain('código DIAN 22');
    expect(incident.reason).toContain('tarifa 16.0000');
    expect(incident.reason).toContain('sus impuestos suman 370.00');
    expect(await salesOf(negative)).toBe(0);
    expect(await salesOf(tooPrecise)).toBe(0);
  });

  it('tipo sin soporte, versión sin conversor o payload inválido: REJECTED con su código', async () => {
    const terminal = await createTerminal(prisma, 'Caja prueba 9');
    const base = saleCompletedEvent(terminal, 1, 1);
    const response = await service.push(
      batch(terminal, [
        { ...base, eventId: newId(), localSeq: 1, eventType: 'Desconocido' },
        { ...base, eventId: newId(), localSeq: 2, protocolVersion: 99 },
        {
          ...base,
          eventId: newId(),
          localSeq: 3,
          payload: { saleId: newId() },
        },
        withPayload(
          { ...base, eventId: newId(), localSeq: 4 },
          { total: '1,5' },
        ),
      ]),
    );
    expect(response.results.map((r) => r.error)).toEqual([
      'UNSUPPORTED_EVENT_TYPE',
      'UNSUPPORTED_PROTOCOL_VERSION',
      'INVALID_PAYLOAD',
      'INVALID_PAYLOAD',
    ]);
    expect(response.results.every((r) => r.status === 'REJECTED')).toBe(true);
  });

  it('un campo opcional nuevo en el payload (caja más reciente) no rompe la venta', async () => {
    const terminal = await createTerminal(prisma, 'Caja prueba 9b');
    const event = saleCompletedEvent(terminal, 1, 1);
    const payload = payloadOf(event) as Payload & { payments: Payload[] };
    const newer = withPayload(event, {
      payments: [{ ...payload.payments[0], cardBrand: 'VISA' }],
      loyaltyPoints: 12,
    });
    expect((await statusOf(service, terminal, newer))?.status).toBe('APPLIED');
  });

  it('un error técnico es FAILED sin detalles internos, y el reintento lo aplica una sola vez', async () => {
    const terminal = await createTerminal(prisma, 'Caja prueba 10');
    const event = saleCompletedEvent(terminal, 1, 1);
    const flaky: SyncEventHandler = {
      eventType: 'SaleCompleted',
      protocolVersions: [1],
      apply: async () => {
        throw new Error('Neon no respondió');
      },
    };
    const failing = new SyncPushService(tenantPrisma, [flaky]);
    expect(await statusOf(failing, terminal, event)).toEqual({
      eventId: event.eventId,
      status: 'FAILED',
      error: 'TECHNICAL_ERROR',
    });
    expect(await salesOf(event)).toBe(0);

    // Dos reintentos a la vez: el reclamo deja pasar solo uno.
    const [a, b] = await Promise.all([
      service.push(batch(terminal, [event])),
      service.push(batch(terminal, [event])),
    ]);
    expect([a.results[0]?.status, b.results[0]?.status]).toEqual([
      'APPLIED',
      'APPLIED',
    ]);
    expect(await salesOf(event)).toBe(1);
  });

  it('FAILED y luego consecutivo repetido: se aplica con incidencia, sin rebotar en FAILED', async () => {
    const terminal = await createTerminal(prisma, 'Caja prueba 11');
    const pending = saleCompletedEvent(terminal, 1, 1);
    const flaky: SyncEventHandler = {
      eventType: 'SaleCompleted',
      protocolVersions: [1],
      apply: async () => {
        throw new Error('corte de red');
      },
    };
    await new SyncPushService(tenantPrisma, [flaky]).push(
      batch(terminal, [pending]),
    );
    // Mientras tanto, otra venta usa el mismo consecutivo.
    await service.push(batch(terminal, [saleCompletedEvent(terminal, 2, 1)]));

    expect((await statusOf(service, terminal, pending))?.status).toBe(
      'APPLIED',
    );
    expect(await salesOf(pending)).toBe(1);
    await expect(
      prisma.syncConflict.count({ where: { eventId: pending.eventId } }),
    ).resolves.toBe(1);
  });
});
