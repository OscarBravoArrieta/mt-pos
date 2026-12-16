import type { TenantPrismaService } from '@mt-pos/backend-tenancy';
import type { SyncPushRequest } from '@mt-pos/shared-contracts';
import { SyncPushService } from './sync-push.service';

const BATCH_TERMINAL = '0193a5c2-8c2f-7d4b-8e3a-5f6b7c8d9e0f';
const OTHER_TERMINAL = '0193a5c2-0000-7000-8000-000000000000';

/**
 * Sin base de datos: un evento declara otra terminal que el lote y el
 * registro del conflicto falla. Nunca debe quedar un ProcessedEvent a nombre
 * de la otra terminal: contaría como su progreso y la marcaría como base
 * vieja (docs/arquitectura.md §5).
 */
describe('SyncPushService: TERMINAL_MISMATCH cuando falla guardar el conflicto', () => {
  it('responde FAILED y no registra nada a nombre de la otra terminal', async () => {
    const processed: unknown[] = [];
    const prisma = {
      syncConflict: {
        createMany: async () => {
          throw new Error('conexión perdida');
        },
      },
      processedEvent: {
        createMany: async (args: { data: unknown[] }) => {
          processed.push(...args.data);
          return { count: args.data.length };
        },
      },
      deviceSyncState: { upsert: async () => ({}) },
    };
    const tenants = {
      client: async () => prisma,
    } as unknown as TenantPrismaService;
    const service = new SyncPushService(tenants, []);
    const request: SyncPushRequest = {
      terminalId: BATCH_TERMINAL,
      deviceSentAt: '2026-12-14T15:00:00Z',
      appVersion: '0.1.0',
      protocolVersion: 1,
      events: [
        {
          eventId: '0193a5c2-1111-7000-8000-000000000001',
          terminalId: OTHER_TERMINAL,
          localSeq: 99_999,
          eventType: 'SaleCompleted',
          aggregateType: 'Sale',
          aggregateId: '0193a5c2-2222-7000-8000-000000000001',
          occurredAt: '2026-12-14T15:00:00Z',
          protocolVersion: 1,
          payload: {},
        },
      ],
    } as unknown as SyncPushRequest;

    const response = await service.push(request);
    expect(response.results).toEqual([
      {
        eventId: '0193a5c2-1111-7000-8000-000000000001',
        status: 'FAILED',
        error: 'TECHNICAL_ERROR',
      },
    ]);
    expect(processed).toEqual([]);
  });
});
