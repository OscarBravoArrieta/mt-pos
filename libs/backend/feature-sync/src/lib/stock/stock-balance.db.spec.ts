// Pruebas de integración del saldo de inventario contra la base real del
// cliente de prueba (Neon): contención de dos cajas sobre el mismo saldo y la
// conciliación (docs/arquitectura.md §2, «Saldo de inventario»). Se saltan si
// no hay TENANT_DATABASE_URL (por ejemplo en el CI, sin secretos).
//
// La base de pruebas guarda movimientos de corridas anteriores, de antes de
// que existiera el saldo, y otros archivos de prueba venden las mismas
// variantes en paralelo. Por eso se mide la brecha entre el saldo y la suma de
// movimientos (leídos en una sola sentencia, con la misma foto): no cambia
// mientras cada venta sume su movimiento y su saldo juntos. Lo propio de cada
// prueba se cuenta por terminal.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  EnvSingleTenantResolver,
  POC_TENANT_ID,
  Prisma,
  TenantPrismaService,
  type TenantPrismaClient,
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
} from '../../testing/poc-fixtures';
import type { SyncEventHandler, TxClient } from '../event-handler';
import { SaleCompletedHandler } from '../handlers/sale-completed.handler';
import { SyncPushService } from '../sync-push.service';
import { reconcileStock } from './stock-reconcile';

const envFile = join(import.meta.dirname, '../../../../../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
const hasDatabase = Boolean(process.env['TENANT_DATABASE_URL']);

const AGUA = POC_IDS.variantId;
const GASEOSA = POC_TAX_IDS.gaseosaVariantId;

describe.skipIf(!hasDatabase)('StockBalance contra la base real', () => {
  const cls = { get: () => POC_TENANT_ID } as unknown as ClsService;
  const tenantPrisma = new TenantPrismaService(
    cls,
    new EnvSingleTenantResolver(process.env),
  );
  let prisma: TenantPrismaClient;
  let service: SyncPushService;

  /**
   * Brecha entre el saldo y la suma de movimientos de una variante en la
   * bodega, sin lote, leídos en la misma sentencia.
   */
  async function gapOf(variantId: string): Promise<number> {
    const [row] = await prisma.$queryRaw<
      { balance: string | null; movements: string | null }[]
    >`
      SELECT
        (SELECT "quantity"::text FROM "StockBalance"
          WHERE "warehouseId" = ${POC_IDS.warehouseId}::uuid
            AND "variantId" = ${variantId}::uuid AND "lotId" IS NULL) AS balance,
        (SELECT SUM("quantity")::text FROM "InventoryMovement"
          WHERE "warehouseId" = ${POC_IDS.warehouseId}::uuid
            AND "variantId" = ${variantId}::uuid AND "lotId" IS NULL) AS movements`;
    return Number(row?.balance ?? 0) - Number(row?.movements ?? 0);
  }

  /** Suma de los movimientos de una variante que registraron esas terminales. */
  async function soldBy(variantId: string, terminals: PocTerminal[]) {
    const sum = await prisma.inventoryMovement.aggregate({
      where: {
        variantId,
        terminalId: { in: terminals.map((t) => t.terminalId) },
      },
      _sum: { quantity: true },
    });
    return Number(sum._sum.quantity ?? 0);
  }

  /** Venta de agua y gaseosa, con las líneas en el orden dado. */
  function twoItemSale(
    terminal: PocTerminal,
    localSeq: number,
    order: readonly string[],
  ): SyncEvent {
    const event = saleCompletedEvent(terminal, localSeq, localSeq);
    const payload = event.payload as Record<string, unknown>;
    return {
      ...event,
      payload: {
        ...payload,
        inventoryMovements: order.map((variantId) => ({
          id: newId(),
          warehouseId: POC_IDS.warehouseId,
          variantId,
          quantity: '-1',
          unitCost: '0',
          totalCost: '0',
        })),
      } as SyncEvent['payload'],
    };
  }

  const batch = (t: PocTerminal, events: SyncEvent[]): SyncPushRequest => ({
    terminalId: t.terminalId,
    deviceSentAt: new Date().toISOString(),
    appVersion: 'test',
    protocolVersion: 1,
    events,
  });

  beforeAll(async () => {
    prisma = await tenantPrisma.client();
    await seedReferenceData(prisma);
    await seedTaxedProducts(prisma);
    service = new SyncPushService(tenantPrisma, [new SaleCompletedHandler()]);
  });

  afterAll(() => tenantPrisma.onModuleDestroy());

  it('el único del saldo es NULLS NOT DISTINCT: sin él, cada venta sin lote crearía otra fila', async () => {
    // Prisma no expresa la cláusula: está editada a mano en la migración
    // init. Si una migración futura regenera el índice, ni el sync ni la
    // conciliación darían error (revisión del PR #33).
    const [index] = await prisma.$queryRaw<
      { unique: boolean; nullsNotDistinct: boolean }[]
    >`
      SELECT i.indisunique AS "unique",
             i.indnullsnotdistinct AS "nullsNotDistinct"
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      WHERE c.relname = 'StockBalance_warehouseId_variantId_lotId_key'`;
    expect(index).toEqual({ unique: true, nullsNotDistinct: true });
  });

  it('dos cajas venden lo mismo a la vez: ninguna pisa a la otra y el saldo sigue a los movimientos', async () => {
    const a = await createTerminal(prisma, 'Caja saldo A');
    const b = await createTerminal(prisma, 'Caja saldo B');
    const before = { agua: await gapOf(AGUA), gaseosa: await gapOf(GASEOSA) };

    // Las dos cajas tocan las mismas dos filas, con las líneas en orden
    // contrario: sin el orden fijo de las llaves se interbloquearían.
    const ROUNDS = 8;
    const statuses: string[] = [];
    for (let i = 1; i <= ROUNDS; i++) {
      const [ra, rb] = await Promise.all([
        service.push(batch(a, [twoItemSale(a, i, [AGUA, GASEOSA])])),
        service.push(batch(b, [twoItemSale(b, i, [GASEOSA, AGUA])])),
      ]);
      statuses.push(...ra.results.map((r) => r.status));
      statuses.push(...rb.results.map((r) => r.status));
    }
    expect(statuses).toEqual(Array(2 * ROUNDS).fill('APPLIED'));

    expect(await soldBy(AGUA, [a, b])).toBe(-2 * ROUNDS);
    expect(await soldBy(GASEOSA, [a, b])).toBe(-2 * ROUNDS);
    // El saldo bajó exactamente lo que sumaron los movimientos.
    expect(await gapOf(AGUA)).toBe(before.agua);
    expect(await gapOf(GASEOSA)).toBe(before.gaseosa);
  }, 120_000);

  it('un evento repetido no descuenta dos veces', async () => {
    const t = await createTerminal(prisma, 'Caja saldo repetido');
    const event = saleCompletedEvent(t, 1, 1);
    const before = await gapOf(AGUA);
    await Promise.all([
      service.push(batch(t, [event])),
      service.push(batch(t, [event])),
    ]);
    await service.push(batch(t, [event]));
    expect(await soldBy(AGUA, [t])).toBe(-1);
    expect(await gapOf(AGUA)).toBe(before);
  });

  /**
   * Handler de ventas que, dentro de la transacción y después de aplicar,
   * lanza `failures` veces el error dado: Postgres deshace todo.
   */
  function failingHandler(error: () => Error, failures: number) {
    const inner = new SaleCompletedHandler();
    const state = { calls: 0 };
    const handler: SyncEventHandler = {
      eventType: inner.eventType,
      protocolVersions: inner.protocolVersions,
      async apply(tx: TxClient, event: SyncEvent, receivedAt: Date) {
        state.calls++;
        await inner.apply(tx, event, receivedAt);
        if (state.calls <= failures) throw error();
      },
    };
    return { handler, state };
  }

  it('un interbloqueo en el SQL del saldo se reintenta en el servidor y descuenta una sola vez', async () => {
    const deadlock = () =>
      new Prisma.PrismaClientKnownRequestError('Raw query failed', {
        code: 'P2010',
        clientVersion: 'test',
        meta: {
          driverAdapterError: {
            cause: { originalCode: '40P01', kind: 'TransactionWriteConflict' },
          },
        },
      });
    const { handler, state } = failingHandler(deadlock, 1);
    const flaky = new SyncPushService(tenantPrisma, [handler]);
    const t = await createTerminal(prisma, 'Caja saldo interbloqueo');
    const before = await gapOf(AGUA);
    const { results } = await flaky.push(
      batch(t, [saleCompletedEvent(t, 1, 1)]),
    );
    expect(results.map((r) => r.status)).toEqual(['APPLIED']);
    expect(state.calls).toBe(2);
    expect(await soldBy(AGUA, [t])).toBe(-1);
    expect(await gapOf(AGUA)).toBe(before);
  });

  it('una transacción vencida esperando un bloqueo queda FAILED, nunca REJECTED', async () => {
    const timeout = () =>
      new Prisma.PrismaClientKnownRequestError('Transaction expired', {
        code: 'P2028',
        clientVersion: 'test',
      });
    const { handler } = failingHandler(timeout, 99);
    const flaky = new SyncPushService(tenantPrisma, [handler]);
    const t = await createTerminal(prisma, 'Caja saldo vencida');
    const { results } = await flaky.push(
      batch(t, [saleCompletedEvent(t, 1, 1)]),
    );
    expect(results.map((r) => r.status)).toEqual(['FAILED']);
    expect(await soldBy(AGUA, [t])).toBe(0);
    expect(
      await prisma.syncRejection.count({ where: { terminalId: t.terminalId } }),
    ).toBe(0);
  });

  it('la conciliación encuentra un saldo que no cuadra, lo reconstruye y lista los negativos', async () => {
    // Variante propia de la prueba: `fix` solo toca su saldo.
    const productId = newId();
    const variantId = newId();
    await prisma.product.create({
      data: {
        id: productId,
        kind: 'STANDARD',
        name: 'Prueba conciliación',
        unitId: POC_IDS.unitId,
        deletedAt: new Date(),
      },
    });
    await prisma.productVariant.create({
      data: {
        id: variantId,
        productId,
        sku: `POC-CONCILIA-${variantId.slice(-12)}`,
        name: 'Prueba conciliación',
        price: '1000',
        isDefault: true,
        deletedAt: new Date(),
      },
    });
    const t = await createTerminal(prisma, 'Caja conciliación');
    const event = saleCompletedEvent(t, 1, 1);
    const payload = event.payload as Record<string, unknown>;
    await service.push(
      batch(t, [
        {
          ...event,
          payload: {
            ...payload,
            inventoryMovements: [
              {
                id: newId(),
                warehouseId: POC_IDS.warehouseId,
                variantId,
                quantity: '-2.5',
                unitCost: '0',
                totalCost: '0',
              },
            ],
          } as SyncEvent['payload'],
        },
      ]),
    );

    // Cuadra, pero quedó negativa (venta sin stock): se lista.
    const clean = await reconcileStock(prisma, { fix: false, variantId });
    expect(clean.differences).toEqual([]);
    expect(clean.negatives).toEqual([
      {
        warehouseId: POC_IDS.warehouseId,
        variantId,
        lotId: null,
        quantity: '-2.5000',
      },
    ]);

    // Un saldo dañado (simulado: ningún código escribe así el saldo).
    await prisma.$executeRaw`
      UPDATE "StockBalance" SET "quantity" = 7
      WHERE "variantId" = ${variantId}::uuid`;
    const found = await reconcileStock(prisma, { fix: false, variantId });
    expect(found.differences).toEqual([
      {
        warehouseId: POC_IDS.warehouseId,
        variantId,
        lotId: null,
        expected: '-2.5000',
        actual: '7.0000',
      },
    ]);
    expect(found.fixed).toBe(false);

    const fixed = await reconcileStock(prisma, { fix: true, variantId });
    expect(fixed.differences).toHaveLength(1);
    expect(fixed.fixed).toBe(true);
    const again = await reconcileStock(prisma, { fix: false, variantId });
    expect(again.differences).toEqual([]);

    // Sin fila de saldo (movimientos de antes de materializarlo): se crea.
    await prisma.$executeRaw`
      DELETE FROM "StockBalance" WHERE "variantId" = ${variantId}::uuid`;
    const missing = await reconcileStock(prisma, { fix: true, variantId });
    expect(missing.differences).toEqual([
      expect.objectContaining({ expected: '-2.5000', actual: null }),
    ]);
    const [row] = await prisma.$queryRaw<{ q: string; at: Date | null }[]>`
      SELECT "quantity"::text AS q, "lastMovementAt" AS at FROM "StockBalance"
      WHERE "variantId" = ${variantId}::uuid`;
    expect(row?.q).toBe('-2.5000');
    expect(row?.at).toBeInstanceOf(Date);
  }, 60_000);
});
