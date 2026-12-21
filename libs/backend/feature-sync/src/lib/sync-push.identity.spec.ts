import { Prisma, type TenantPrismaService } from '@mt-pos/backend-tenancy';
import type { SyncPushRequest } from '@mt-pos/shared-contracts';
import type { SyncEventHandler } from './event-handler';
import { SyncPushService } from './sync-push.service';

const TERMINAL = '0193a5c2-8c2f-7d4b-8e3a-5f6b7c8d9e0f';
const EVENT_ID = '0193a5c2-1111-7000-8000-000000000001';
const OTHER_EVENT_ID = '0193a5c2-1111-7000-8000-000000000002';

/**
 * Sin base de datos: carreras entre dos envíos del mismo evento, o de dos
 * copias de la base, entre las lecturas de `identity()` y la transacción
 * (revisión del PR #30). Un `LOCAL_SEQ_REUSED` falso marca a una caja sana
 * como copia vieja y la deja sin vender.
 */
function setup(options: {
  /** Respuestas de `processedEvent.findUnique`, en orden. */
  readonly findUnique: readonly unknown[];
  /** Lo que lanza la transacción de aplicar (si se llega a ella). */
  readonly txError?: unknown;
  readonly registeredByAnother?: boolean;
}) {
  const findUnique = [...options.findUnique];
  const conflicts: unknown[] = [];
  let transactions = 0;
  const prisma = {
    processedEvent: {
      findUnique: async () => findUnique.shift() ?? null,
      findFirst: async () =>
        options.registeredByAnother ? { eventId: OTHER_EVENT_ID } : null,
    },
    syncConflict: {
      createMany: async (args: { data: unknown[] }) => {
        conflicts.push(...args.data);
        return { count: args.data.length };
      },
    },
    deviceSyncState: { upsert: async () => ({}) },
    $transaction: async () => {
      transactions++;
      throw options.txError ?? new Error('no debía aplicarse');
    },
  };
  const tenants = {
    client: async () => prisma,
  } as unknown as TenantPrismaService;
  const handler: SyncEventHandler = {
    eventType: 'SaleCompleted',
    protocolVersions: [1],
    apply: async () => undefined,
  };
  const service = new SyncPushService(tenants, [handler]);
  return { service, conflicts, transactions: () => transactions };
}

function request(): SyncPushRequest {
  return {
    terminalId: TERMINAL,
    deviceSentAt: '2026-12-21T15:00:00Z',
    appVersion: '0.1.0',
    protocolVersion: 1,
    events: [
      {
        eventId: EVENT_ID,
        terminalId: TERMINAL,
        localSeq: 7,
        eventType: 'SaleCompleted',
        aggregateType: 'Sale',
        aggregateId: '0193a5c2-2222-7000-8000-000000000001',
        occurredAt: '2026-12-21T15:00:00Z',
        protocolVersion: 1,
        payload: {},
      },
    ],
  } as unknown as SyncPushRequest;
}

describe('SyncPushService: identidad con envíos concurrentes', () => {
  it('si otro envío del mismo evento lo registra entre las dos lecturas, no es LOCAL_SEQ_REUSED', async () => {
    // Por eventId aún no está; por localSeq ya aparece, con el mismo eventId.
    const { service, conflicts, transactions } = setup({
      findUnique: [null, { eventId: EVENT_ID, status: 'APPLIED' }],
    });
    const response = await service.push(request());
    expect(response.results).toEqual([
      { eventId: EVENT_ID, status: 'APPLIED' },
    ]);
    expect(conflicts).toEqual([]);
    expect(transactions()).toBe(0);
  });

  it('si otra copia ocupa el localSeq mientras se aplica, responde LOCAL_SEQ_REUSED sin agotar reintentos', async () => {
    const { service, conflicts, transactions } = setup({
      // identity() inicial: evento nuevo. Tras el choque: el localSeq ya es
      // de otro evento.
      findUnique: [null, null, null, { eventId: OTHER_EVENT_ID, status: 'APPLIED' }],
      txError: new Prisma.PrismaClientKnownRequestError('Unique constraint', {
        code: 'P2002',
        clientVersion: 'test',
      }),
      registeredByAnother: true,
    });
    const response = await service.push(request());
    expect(response.results).toEqual([
      { eventId: EVENT_ID, status: 'CONFLICT', error: 'LOCAL_SEQ_REUSED' },
    ]);
    expect(conflicts).toHaveLength(1);
    expect(transactions()).toBe(1);
  });
});
