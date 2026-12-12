import { ForbiddenException } from '@nestjs/common';
import { DEVICE_ID_KEY } from '@mt-pos/backend-tenancy';
import type { ClsService } from 'nestjs-cls';
import type { SyncPushInput } from './graphql/sync-push.types';
import { SyncResolver } from './sync.resolver';
import type { SyncPullInput } from './graphql/sync-pull.types';
import type { SyncPullService } from './sync-pull.service';
import type { SyncPushService } from './sync-push.service';

const DEVICE = '0193a5c2-8c2f-7d4b-8e3a-5f6b7c8d9e0f';

function setup() {
  const pushed: SyncPushInput[] = [];
  const sync = {
    push: async (input: SyncPushInput) => {
      pushed.push(input);
      return { serverTime: '', serverProtocolMin: 1, results: [] };
    },
  } as unknown as SyncPushService;
  const pulled: SyncPullInput[] = [];
  const pull = {
    pull: async (input: SyncPullInput) => {
      pulled.push(input);
      return { serverTime: '', toVersion: '0', hasMore: false, changes: [] };
    },
  } as unknown as SyncPullService;
  const cls = {
    get: (key: string) => (key === DEVICE_ID_KEY ? DEVICE : undefined),
  } as unknown as ClsService;
  return { resolver: new SyncResolver(sync, cls, pull), pushed, pulled };
}

const batch = (terminalId: string) =>
  ({
    terminalId,
    deviceSentAt: '2026-12-09T15:00:00Z',
    appVersion: '0.1.0',
    protocolVersion: 1,
    events: [],
  }) as SyncPushInput;

describe('SyncResolver.syncPush', () => {
  it('acepta el lote de la terminal del token', async () => {
    const { resolver, pushed } = setup();
    await resolver.syncPush(batch(DEVICE));
    expect(pushed).toHaveLength(1);
  });

  it('rechaza el lote de otra terminal sin procesarlo', () => {
    const { resolver, pushed } = setup();
    expect(() =>
      resolver.syncPush(batch('0193a5c2-0000-7000-8000-000000000000')),
    ).toThrow(ForbiddenException);
    expect(pushed).toHaveLength(0);
  });
});

describe('SyncResolver.syncPull', () => {
  it('responde a la terminal del token', async () => {
    const { resolver, pulled } = setup();
    await resolver.syncPull({ terminalId: DEVICE, sinceVersion: '0' });
    expect(pulled).toHaveLength(1);
  });

  it('no entrega datos de otra terminal', () => {
    const { resolver, pulled } = setup();
    expect(() =>
      resolver.syncPull({
        terminalId: '0193a5c2-0000-7000-8000-000000000000',
        sinceVersion: '0',
      }),
    ).toThrow(ForbiddenException);
    expect(pulled).toHaveLength(0);
  });
});
