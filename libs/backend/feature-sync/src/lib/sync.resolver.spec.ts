import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import {
  DEVICE_ID_KEY,
  type DeviceAccess,
  type DeviceAccessGate,
  TENANT_ID_KEY,
  type TerminalProgress,
} from '@mt-pos/backend-tenancy';
import { GraphQLError } from 'graphql';
import type { ClsService } from 'nestjs-cls';
import type { SyncPushInput } from './graphql/sync-push.types';
import { SyncResolver } from './sync.resolver';
import type { SyncPullInput } from './graphql/sync-pull.types';
import type { SyncPullService } from './sync-pull.service';
import type { SyncPushService } from './sync-push.service';

const DEVICE = '0193a5c2-8c2f-7d4b-8e3a-5f6b7c8d9e0f';
const TENANT = '0193a5c2-7b1e-7c3a-9d2f-4e5a6b7c8d9e';
const OTHER = '0193a5c2-0000-7000-8000-000000000000';

function setup(
  access: DeviceAccess = 'OK',
  received: bigint | null = 41n,
  staleClearedAt: Date | null = null,
) {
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
    get: (key: string) =>
      key === DEVICE_ID_KEY
        ? DEVICE
        : key === TENANT_ID_KEY
          ? TENANT
          : undefined,
  } as unknown as ClsService;
  const checked: [string, string][] = [];
  const gate = {
    check: async (tenantId: string, deviceId: string) => {
      checked.push([tenantId, deviceId]);
      return access;
    },
    staleClearance: (tenantId: string, deviceId: string) =>
      tenantId === TENANT && deviceId === DEVICE ? staleClearedAt : null,
  } as unknown as DeviceAccessGate;
  const progress = {
    lastConfirmedSeq: async (tenantId: string, deviceId: string) =>
      tenantId === TENANT && deviceId === DEVICE ? received : null,
  } as unknown as TerminalProgress;
  return {
    resolver: new SyncResolver(sync, cls, pull, gate, progress),
    pushed,
    pulled,
    checked,
  };
}

const batch = (terminalId: string) =>
  ({
    terminalId,
    deviceSentAt: '2026-12-09T15:00:00Z',
    appVersion: '0.1.0',
    protocolVersion: 1,
    events: [],
  }) as SyncPushInput;

const pullInput = (terminalId: string): SyncPullInput => ({
  terminalId,
  sinceVersion: '0',
});

describe('SyncResolver.syncServerInfo', () => {
  it('anuncia las capacidades del servidor', () => {
    const info = setup().resolver.syncServerInfo();
    expect(info.capabilities).toEqual([
      'lastReceivedSeq',
      'pairingLastLocalSeq',
      'staleBaseClearance',
      'drawerOpened',
      'cashShifts',
      'cashMovements',
    ]);
  });
});

describe('SyncResolver.syncPush', () => {
  it('acepta el lote de la terminal del token', async () => {
    const { resolver, pushed, checked } = setup();
    await resolver.syncPush(batch(DEVICE));
    expect(pushed).toHaveLength(1);
    expect(checked).toEqual([[TENANT, DEVICE]]);
  });

  it('rechaza el lote de otra terminal sin procesarlo', async () => {
    const { resolver, pushed } = setup();
    await expect(resolver.syncPush(batch(OTHER))).rejects.toThrow(
      ForbiddenException,
    );
    expect(pushed).toHaveLength(0);
  });

  it('a una caja revocada le responde como a un token inválido', async () => {
    const { resolver, pushed } = setup('REVOKED');
    await expect(resolver.syncPush(batch(DEVICE))).rejects.toThrow(
      UnauthorizedException,
    );
    expect(pushed).toHaveLength(0);
  });

  it('con el comercio suspendido no recibe nada y avisa', async () => {
    const { resolver, pushed } = setup('TENANT_SUSPENDED');
    const error = await resolver.syncPush(batch(DEVICE)).catch((e) => e);
    expect(error).toBeInstanceOf(GraphQLError);
    expect((error as GraphQLError).extensions['code']).toBe('TENANT_SUSPENDED');
    expect(pushed).toHaveLength(0);
  });
});

describe('SyncResolver.syncPull', () => {
  it('responde a la terminal del token', async () => {
    const { resolver, pulled } = setup();
    await resolver.syncPull(pullInput(DEVICE));
    expect(pulled).toHaveLength(1);
  });

  it('no entrega datos de otra terminal', async () => {
    const { resolver, pulled } = setup();
    await expect(resolver.syncPull(pullInput(OTHER))).rejects.toThrow(
      ForbiddenException,
    );
    expect(pulled).toHaveLength(0);
  });

  it('no entrega datos a una caja revocada', async () => {
    const { resolver, pulled } = setup('REVOKED');
    await expect(resolver.syncPull(pullInput(DEVICE))).rejects.toThrow(
      UnauthorizedException,
    );
    expect(pulled).toHaveLength(0);
  });

  it('no entrega datos con el comercio suspendido', async () => {
    const { resolver, pulled } = setup('TENANT_SUSPENDED');
    const error = await resolver.syncPull(pullInput(DEVICE)).catch((e) => e);
    expect((error as GraphQLError).extensions['code']).toBe('TENANT_SUSPENDED');
    expect(pulled).toHaveLength(0);
  });
});

describe('SyncResolver: lastReceivedSeq', () => {
  it('push y pull devuelven el mayor localSeq recibido de la terminal del token', async () => {
    const { resolver } = setup();
    await expect(resolver.syncPush(batch(DEVICE))).resolves.toMatchObject({
      lastReceivedSeq: '41',
    });
    await expect(resolver.syncPull(pullInput(DEVICE))).resolves.toMatchObject({
      lastReceivedSeq: '41',
    });
  });

  it('null si el servidor no ha recibido nada de la terminal', async () => {
    const { resolver } = setup('OK', null);
    await expect(resolver.syncPull(pullInput(DEVICE))).resolves.toMatchObject({
      lastReceivedSeq: null,
    });
  });

  it('si falla el cálculo, responde null y no tumba el lote ya aplicado', async () => {
    const { resolver, pushed } = setup();
    (
      resolver as unknown as {
        progress: { lastConfirmedSeq: () => Promise<bigint> };
      }
    ).progress.lastConfirmedSeq = async () => {
      throw new Error('base del tenant caída');
    };
    await expect(resolver.syncPush(batch(DEVICE))).resolves.toMatchObject({
      lastReceivedSeq: null,
    });
    expect(pushed).toHaveLength(1);
  });
});

describe('SyncResolver: staleClearedAt', () => {
  it('push y pull devuelven el último desbloqueo de base vieja de la terminal', async () => {
    const cleared = new Date('2026-12-24T15:00:00.123Z');
    const { resolver } = setup('OK', 41n, cleared);
    await expect(resolver.syncPush(batch(DEVICE))).resolves.toMatchObject({
      staleClearedAt: '2026-12-24T15:00:00.123Z',
    });
    await expect(resolver.syncPull(pullInput(DEVICE))).resolves.toMatchObject({
      staleClearedAt: '2026-12-24T15:00:00.123Z',
    });
  });

  it('null si soporte nunca la desbloqueó', async () => {
    const { resolver } = setup();
    await expect(resolver.syncPull(pullInput(DEVICE))).resolves.toMatchObject({
      staleClearedAt: null,
    });
  });
});
