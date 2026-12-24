import type { TenantStatus } from '../../generated/control-plane/client';
import { DEVICE_ACCESS_TTL_MS, DeviceAccessGate } from './device-access';
import type { DeviceRecord, DeviceRegistry } from './device-registry';

const TENANT = '0193a5c2-7b1e-7c3a-9d2f-4e5a6b7c8d9e';
const DEVICE = '0193a5c2-8c2f-7d4b-8e3a-5f6b7c8d9e0f';

function setup() {
  let nowMs = Date.parse('2026-12-14T15:00:00Z');
  let device: DeviceRecord | null = {
    id: DEVICE,
    tenantId: TENANT,
    credentialHash: 'h',
    revokedAt: null,
    tenantStatus: 'ACTIVE',
  };
  let lookups = 0;
  const registry = {
    findDevice: async () => {
      lookups++;
      return device;
    },
  } as unknown as DeviceRegistry;
  const gate = new DeviceAccessGate(registry, () => new Date(nowMs));
  return {
    gate,
    check: () => gate.check(TENANT, DEVICE),
    set: (patch: Partial<DeviceRecord> | null) => {
      device =
        patch === null ? null : { ...(device as DeviceRecord), ...patch };
    },
    advance: (ms: number) => {
      nowMs += ms;
    },
    lookups: () => lookups,
  };
}

describe('DeviceAccessGate', () => {
  it('una caja activa de un tenant ACTIVE sincroniza', async () => {
    const { check } = setup();
    await expect(check()).resolves.toBe('OK');
  });

  it('revocada, sin registro o de otro tenant: REVOKED', async () => {
    const revoked = setup();
    revoked.set({ revokedAt: new Date() });
    await expect(revoked.check()).resolves.toBe('REVOKED');

    const missing = setup();
    missing.set(null);
    await expect(missing.check()).resolves.toBe('REVOKED');

    const other = setup();
    await expect(
      other.gate.check('0193a5c2-0000-7000-8000-000000000000', DEVICE),
    ).resolves.toBe('REVOKED');
  });

  it('comercio suspendido: TENANT_SUSPENDED; cancelado o en alta: REVOKED', async () => {
    const cases: [TenantStatus, string][] = [
      ['SUSPENDED', 'TENANT_SUSPENDED'],
      ['CANCELLED', 'REVOKED'],
      ['PROVISIONING', 'REVOKED'],
    ];
    for (const [tenantStatus, expected] of cases) {
      const ctx = setup();
      ctx.set({ tenantStatus });
      await expect(ctx.check()).resolves.toBe(expected);
    }
  });

  it('guarda el resultado por caja durante el TTL y luego vuelve a consultar', async () => {
    const { check, set, advance, lookups } = setup();
    await check();
    set({ tenantStatus: 'SUSPENDED' });
    advance(DEVICE_ACCESS_TTL_MS - 1);
    await expect(check()).resolves.toBe('OK');
    expect(lookups()).toBe(1);
    advance(1);
    await expect(check()).resolves.toBe('TENANT_SUSPENDED');
    expect(lookups()).toBe(2);
    // Al reactivar, la caja vuelve a sincronizar tras el TTL.
    set({ tenantStatus: 'ACTIVE' });
    advance(DEVICE_ACCESS_TTL_MS);
    await expect(check()).resolves.toBe('OK');
  });

  it('REVOKED no se guarda: una caja re-emparejada sincroniza enseguida', async () => {
    const { check, set, lookups } = setup();
    set({ revokedAt: new Date('2026-12-21T12:00:00Z') });
    await expect(check()).resolves.toBe('REVOKED');
    // Re-emparejada en el mismo instante: el registro ya no está revocado.
    set({ revokedAt: null });
    await expect(check()).resolves.toBe('OK');
    expect(lookups()).toBe(2);
  });

  it('guarda el último desbloqueo de base vieja con el acceso y lo ve en el siguiente vencimiento', async () => {
    const { gate, check, set, advance } = setup();
    await check();
    expect(gate.staleClearance(TENANT, DEVICE)).toBeNull();
    const cleared = new Date('2026-12-14T15:00:10Z');
    set({ staleClearedAt: cleared });
    await check();
    // Todavía del caché.
    expect(gate.staleClearance(TENANT, DEVICE)).toBeNull();
    advance(DEVICE_ACCESS_TTL_MS);
    await check();
    expect(gate.staleClearance(TENANT, DEVICE)).toEqual(cleared);
    // Una caja revocada no la recibe.
    set({ revokedAt: new Date() });
    advance(DEVICE_ACCESS_TTL_MS);
    await expect(check()).resolves.toBe('REVOKED');
    expect(gate.staleClearance(TENANT, DEVICE)).toBeNull();
  });
});
