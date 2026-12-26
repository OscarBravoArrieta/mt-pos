import { generateKeyPairSync } from 'node:crypto';
import type { TenantStatus } from '../../generated/control-plane/client';
import {
  DeviceAuthError,
  DeviceAuthService,
  type IssuePairingCodeInput,
  issuePairingCode,
  PairingError,
  revokeDevice,
  type RevokeDeviceInput,
} from './device-auth.service';
import {
  type DeviceRecord,
  DeviceRegistry,
  type DeviceRevocation,
  type RevocationResult,
  type NewPairingCode,
  type PairingRedemption,
  type RedemptionResult,
  type TenantRecord,
} from './device-registry';
import { hashSecret } from './device-secrets';
import { TerminalProgress } from './terminal-progress';
import { AccessTokenSigner } from '../access-token';

const TENANT = '0193a5c2-7b1e-7c3a-9d2f-4e5a6b7c8d9e';
const TERMINAL = '0193a5c2-8c2f-7d4b-8e3a-5f6b7c8d9e0f';
const OPERATOR = '0193a5c2-9d30-7e5c-9f4b-6a7b8c9d0e1f';

interface StoredDevice {
  tenantId: string;
  credentialHash: string;
  revokedAt: Date | null;
  revokedBy?: string | null;
  revokeReason?: string | null;
  platform: string;
  appVersion: string;
  lastSeenAt: Date | null;
}

/** Registro en memoria con la misma semántica que `PrismaDeviceRegistry`. */
class InMemoryRegistry extends DeviceRegistry {
  tenant: TenantRecord = { id: TENANT, slug: 'tienda-sol', status: 'ACTIVE' };
  operators = new Map([['soporte@marjo.co', OPERATOR]]);
  codes: (Omit<NewPairingCode, 'expiresAt'> & {
    expiresAt: Date;
    usedAt: Date | null;
  })[] = [];
  devices = new Map<string, StoredDevice>();

  async findTenant(idOrSlug: string) {
    return idOrSlug === this.tenant.id || idOrSlug === this.tenant.slug
      ? this.tenant
      : null;
  }
  async findOperator(email: string) {
    return this.operators.get(email) ?? null;
  }
  async findDevice(deviceId: string): Promise<DeviceRecord | null> {
    const d = this.devices.get(deviceId);
    return d
      ? {
          id: deviceId,
          tenantId: d.tenantId,
          credentialHash: d.credentialHash,
          revokedAt: d.revokedAt,
          tenantStatus: this.tenant.status,
        }
      : null;
  }
  async createPairingCode(code: NewPairingCode, now: Date) {
    for (const c of this.codes) {
      if (c.terminalId === code.terminalId && !c.usedAt && c.expiresAt > now) {
        c.expiresAt = now;
      }
    }
    this.codes.push({ ...code, usedAt: null });
  }
  async findPairingCode(codeHash: string, now: Date) {
    const c = this.codes.find(
      (x) => x.codeHash === codeHash && !x.usedAt && x.expiresAt > now,
    );
    return c ? { tenantId: c.tenantId, terminalId: c.terminalId } : null;
  }
  async redeemPairingCode(r: PairingRedemption): Promise<RedemptionResult> {
    const code = this.codes.find(
      (c) => c.codeHash === r.codeHash && !c.usedAt && c.expiresAt > r.now,
    );
    if (!code) return { outcome: 'INVALID_CODE' };
    if (this.tenant.status !== 'ACTIVE')
      return { outcome: 'TENANT_NOT_ACTIVE' };
    if (
      r.expectedTerminalId !== undefined &&
      r.expectedTerminalId !== code.terminalId
    )
      return { outcome: 'TERMINAL_MISMATCH' };
    if (code.replace && r.expectedTerminalId === undefined)
      return { outcome: 'REPLACE_WITHOUT_LOCAL_DATA' };
    const existing = this.devices.get(code.terminalId);
    if (existing && existing.revokedAt === null && !code.replace) {
      return { outcome: 'ALREADY_PAIRED' };
    }
    if (existing && r.expectedTerminalId === undefined) {
      return { outcome: 'REPLACE_WITHOUT_LOCAL_DATA' };
    }
    code.usedAt = r.now;
    this.devices.set(code.terminalId, {
      tenantId: code.tenantId,
      credentialHash: r.credentialHash,
      revokedAt: null,
      platform: r.platform,
      appVersion: r.appVersion,
      lastSeenAt: null,
    });
    return {
      outcome: 'PAIRED',
      deviceId: code.terminalId,
      tenantId: code.tenantId,
    };
  }
  async revokeDevice(v: DeviceRevocation): Promise<RevocationResult> {
    const d = this.devices.get(v.deviceId) as StoredDevice;
    for (const c of this.codes) {
      if (c.terminalId === v.deviceId && !c.usedAt && c.expiresAt > v.now) {
        c.expiresAt = v.now;
      }
    }
    if (d.revokedAt !== null) return 'ALREADY_REVOKED';
    d.revokedAt = v.now;
    d.revokedBy = v.revokedBy;
    d.revokeReason = v.reason;
    return 'REVOKED';
  }
  async recordSeen(deviceId: string, now: Date, appVersion: string) {
    const d = this.devices.get(deviceId) as StoredDevice;
    d.lastSeenAt = now;
    d.appVersion = appVersion;
  }
}

/** Mayor localSeq que el servidor recibió por terminal (ProcessedEvent). */
class InMemoryProgress extends TerminalProgress {
  confirmed = new Map<string, bigint>();
  async lastConfirmedSeq(_tenantId: string, terminalId: string) {
    return this.confirmed.get(terminalId) ?? null;
  }
}

function setup() {
  let now = new Date('2026-12-09T15:00:00Z');
  const clock = () => now;
  const registry = new InMemoryRegistry();
  const signer = new AccessTokenSigner(
    new Map([['k1', generateKeyPairSync('ed25519').privateKey]]),
    'k1',
  );
  const progress = new InMemoryProgress();
  const service = new DeviceAuthService(registry, signer, progress, clock);
  const input = (
    overrides: Partial<IssuePairingCodeInput> = {},
  ): IssuePairingCodeInput => ({
    tenant: 'tienda-sol',
    terminalId: TERMINAL,
    operatorEmail: 'soporte@marjo.co',
    replace: false,
    findTerminal: async (_tenant, id) =>
      id === TERMINAL ? { id, name: 'Caja 1' } : null,
    ...overrides,
  });
  return {
    registry,
    progress,
    service,
    issue: (overrides?: Partial<IssuePairingCodeInput>) =>
      issuePairingCode(registry, input(overrides), clock),
    revoke: (overrides: Partial<RevokeDeviceInput> = {}) =>
      revokeDevice(
        registry,
        {
          tenant: 'tienda-sol',
          terminalId: TERMINAL,
          operatorEmail: 'soporte@marjo.co',
          reason: 'Caja robada',
          ...overrides,
        },
        clock,
      ),
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

const pairing = (code: string) => ({
  code,
  platform: 'windows' as const,
  appVersion: '0.1.0',
});

async function expectAuthError(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toBeInstanceOf(DeviceAuthError);
  await promise.catch((error: DeviceAuthError) =>
    expect(error.code).toBe(code),
  );
}

async function expectPairingError(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toBeInstanceOf(PairingError);
  await promise.catch((error: PairingError) => expect(error.code).toBe(code));
}

describe('issuePairingCode', () => {
  it('emite un código de 10 minutos y guarda solo su hash', async () => {
    const { issue, registry } = setup();
    const issued = await issue();
    expect(issued.code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    expect(issued.expiresAt.toISOString()).toBe('2026-12-09T15:10:00.000Z');
    expect(issued.terminalName).toBe('Caja 1');
    const [stored] = registry.codes;
    expect(stored).toMatchObject({
      tenantId: TENANT,
      terminalId: TERMINAL,
      terminalName: 'Caja 1',
      createdBy: OPERATOR,
      replace: false,
    });
    expect(JSON.stringify(stored)).not.toContain(issued.code);
    expect(stored.codeHash).toBe(hashSecret(issued.code.replace('-', '')));
  });

  it('acepta el tenant por id o por slug', async () => {
    const { issue } = setup();
    await expect(issue({ tenant: TENANT })).resolves.toBeDefined();
  });

  it('rechaza tenant desconocido o no ACTIVE', async () => {
    const { issue, registry } = setup();
    await expectPairingError(issue({ tenant: 'otra' }), 'TENANT_NOT_FOUND');
    for (const status of [
      'PROVISIONING',
      'SUSPENDED',
      'CANCELLED',
    ] as TenantStatus[]) {
      registry.tenant = { ...registry.tenant, status };
      await expectPairingError(issue(), 'TENANT_NOT_ACTIVE');
    }
  });

  it('exige un operador autorizado, una terminal UUID y que exista activa', async () => {
    const { issue } = setup();
    await expectPairingError(
      issue({ operatorEmail: 'nadie@x.co' }),
      'OPERATOR_NOT_ALLOWED',
    );
    await expectPairingError(issue({ terminalId: 'caja-1' }), 'INVALID_INPUT');
    await expectPairingError(
      issue({ terminalId: '0193a5c2-0000-7000-8000-000000000000' }),
      'TERMINAL_NOT_FOUND',
    );
  });

  it('no empareja una terminal ya emparejada salvo con replace', async () => {
    const { issue, service } = setup();
    await service.pair(pairing((await issue()).code));
    await expectPairingError(issue(), 'DEVICE_ALREADY_PAIRED');
    await expect(issue({ replace: true })).resolves.toBeDefined();
  });
});

describe('DeviceAuthService.pair', () => {
  it('canjea el código: deviceId = terminal y secreto guardado como hash', async () => {
    const { issue, service, registry } = setup();
    const { code } = await issue();
    const paired = await service.pair(pairing(code.toLowerCase()));
    expect(paired.deviceId).toBe(TERMINAL);
    expect(paired.tenantId).toBe(TENANT);
    expect(Buffer.from(paired.deviceSecret, 'base64url')).toHaveLength(32);
    const device = registry.devices.get(TERMINAL) as StoredDevice;
    expect(device.credentialHash).toBe(hashSecret(paired.deviceSecret));
    expect(JSON.stringify(device)).not.toContain(paired.deviceSecret);
    expect(device.platform).toBe('windows');
  });

  it('un código de otra terminal se rechaza sin gastarlo', async () => {
    const { issue, service } = setup();
    const { code } = await issue();
    await expectAuthError(
      service.pair({
        ...pairing(code),
        terminalId: '0193a5c2-0000-7000-8000-000000000000',
      }),
      'PAIRING_CODE_INVALID',
    );
    // Con la terminal correcta (o sin decirla), el mismo código sirve.
    await expect(
      service.pair({ ...pairing(code), terminalId: TERMINAL }),
    ).resolves.toMatchObject({ deviceId: TERMINAL });
  });

  it('un código de replace no sirve a una caja sin base local, y no se gasta', async () => {
    const { issue, service, registry } = setup();
    const first = await service.pair(pairing((await issue()).code));
    const { code } = await issue({ replace: true });
    // Sin terminal: la caja perdió su base. Debe enrolarse como terminal nueva.
    await expectAuthError(service.pair(pairing(code)), 'PAIRING_CODE_INVALID');
    // El log le dice a soporte qué hacer; a la caja solo le llega el código.
    await expect(service.pair(pairing(code))).rejects.toMatchObject({
      reason: expect.stringMatching(
        /^Canje: REPLACE_WITHOUT_LOCAL_DATA\. .*enrólela como terminal nueva/,
      ),
    });
    // La caja original no perdió su credencial.
    await expect(
      service.issueToken({ ...first, appVersion: '0.1.0' }),
    ).resolves.toBeDefined();
    expect(registry.codes.at(-1)?.usedAt).toBeNull();
    // Con la base intacta, el mismo código sí sirve.
    await expect(
      service.pair({ ...pairing(code), terminalId: TERMINAL }),
    ).resolves.toMatchObject({ deviceId: TERMINAL });
  });

  it('el código es de un solo uso', async () => {
    const { issue, service } = setup();
    const { code } = await issue();
    await service.pair(pairing(code));
    await expectAuthError(service.pair(pairing(code)), 'PAIRING_CODE_INVALID');
  });

  it('emitir otro código para la terminal anula el anterior: solo sirve el último', async () => {
    const { issue, service, advance } = setup();
    const first = await issue();
    advance(60_000);
    const second = await issue();
    await expectAuthError(
      service.pair(pairing(first.code)),
      'PAIRING_CODE_INVALID',
    );
    await expect(service.pair(pairing(second.code))).resolves.toMatchObject({
      deviceId: TERMINAL,
    });
  });

  it('el código vence a los 10 minutos', async () => {
    const { issue, service, advance } = setup();
    const { code } = await issue();
    advance(10 * 60 * 1000);
    await expectAuthError(service.pair(pairing(code)), 'PAIRING_CODE_INVALID');
  });

  it('rechaza códigos mal formados, inexistentes y plataformas desconocidas', async () => {
    const { issue, service } = setup();
    const { code } = await issue();
    await expectAuthError(service.pair(pairing('123')), 'PAIRING_CODE_INVALID');
    await expectAuthError(
      service.pair(pairing('ZZZZ-ZZZZ')),
      'PAIRING_CODE_INVALID',
    );
    await expectAuthError(
      service.pair({ ...pairing(code), platform: 'ios' as 'windows' }),
      'PAIRING_CODE_INVALID',
    );
  });

  it('con replace, la credencial anterior deja de servir', async () => {
    const { issue, service } = setup();
    const first = await service.pair(pairing((await issue()).code));
    // La caja reinstalada conserva su base: presenta su terminal.
    const second = await service.pair({
      ...pairing((await issue({ replace: true })).code),
      terminalId: TERMINAL,
    });
    expect(second.deviceSecret).not.toBe(first.deviceSecret);
    await expectAuthError(
      service.issueToken({ ...first, appVersion: '0.1.0' }),
      'DEVICE_AUTH_FAILED',
    );
    await expect(
      service.issueToken({ ...second, appVersion: '0.1.0' }),
    ).resolves.toBeDefined();
  });
});

describe('DeviceAuthService.issueToken y verifyAccessToken', () => {
  async function paired() {
    const ctx = setup();
    const device = await ctx.service.pair(pairing((await ctx.issue()).code));
    return { ...ctx, device };
  }

  it('cambia el secreto por un token con el tenant y el dispositivo', async () => {
    const { service, device, registry } = await paired();
    const token = await service.issueToken({
      deviceId: device.deviceId,
      deviceSecret: device.deviceSecret,
      appVersion: '0.2.0',
    });
    expect(token.expiresAt).toBe('2026-12-09T15:15:00.000Z');
    await expect(service.verifyAccessToken(token.accessToken)).resolves.toEqual(
      { tenantId: TENANT, deviceId: TERMINAL },
    );
    const stored = registry.devices.get(TERMINAL) as StoredDevice;
    expect(stored.lastSeenAt?.toISOString()).toBe('2026-12-09T15:00:00.000Z');
    expect(stored.appVersion).toBe('0.2.0');
  });

  it('el mismo error para dispositivo desconocido, secreto errado o revocado', async () => {
    const { service, device, registry } = await paired();
    const request = { ...device, appVersion: '0.1.0' };
    await expectAuthError(
      service.issueToken({ ...request, deviceId: 'no-existe' }),
      'DEVICE_AUTH_FAILED',
    );
    await expectAuthError(
      service.issueToken({ ...request, deviceSecret: 'otro' }),
      'DEVICE_AUTH_FAILED',
    );
    (registry.devices.get(TERMINAL) as StoredDevice).revokedAt = new Date();
    await expectAuthError(service.issueToken(request), 'DEVICE_AUTH_FAILED');
  });

  it('un tenant CANCELLED o PROVISIONING no recibe token; SUSPENDED sí (lo bloquea el sync)', async () => {
    const { service, device, registry } = await paired();
    const request = { ...device, appVersion: '0.1.0' };
    registry.tenant = { ...registry.tenant, status: 'SUSPENDED' };
    await expect(service.issueToken(request)).resolves.toBeDefined();
    for (const status of ['CANCELLED', 'PROVISIONING'] as TenantStatus[]) {
      registry.tenant = { ...registry.tenant, status };
      await expectAuthError(service.issueToken(request), 'DEVICE_AUTH_FAILED');
    }
  });

  it('el token vence a los 15 minutos', async () => {
    const { service, device, advance } = await paired();
    const { accessToken } = await service.issueToken({
      ...device,
      appVersion: '0.1.0',
    });
    advance(15 * 60 * 1000 + 31_000);
    await expectAuthError(
      service.verifyAccessToken(accessToken),
      'UNAUTHENTICATED',
    );
  });

  it('el motivo interno nunca incluye el secreto', async () => {
    const { service, device } = await paired();
    const wrong = `${device.deviceSecret}x`;
    await service
      .issueToken({ ...device, deviceSecret: wrong, appVersion: '0.1.0' })
      .catch((error: DeviceAuthError) => {
        expect(error.reason).not.toContain(wrong);
        expect(error.message).not.toContain(device.deviceSecret);
      });
  });
});

describe('revokeDevice', () => {
  async function paired() {
    const ctx = setup();
    const device = await ctx.service.pair(pairing((await ctx.issue()).code));
    return { ...ctx, request: { ...device, appVersion: '0.1.0' } };
  }

  it('revoca: la caja deja de recibir token y queda quién y por qué', async () => {
    const { revoke, service, registry, request } = await paired();
    await expect(revoke()).resolves.toEqual({
      result: 'REVOKED',
      tenantId: TENANT,
    });
    const stored = registry.devices.get(TERMINAL) as StoredDevice;
    expect(stored.revokedAt?.toISOString()).toBe('2026-12-09T15:00:00.000Z');
    expect(stored.revokedBy).toBe(OPERATOR);
    expect(stored.revokeReason).toBe('Caja robada');
    await expectAuthError(service.issueToken(request), 'DEVICE_AUTH_FAILED');
  });

  it('es idempotente y sin motivo guarda null', async () => {
    const { revoke, registry } = await paired();
    await revoke({ reason: '  ' });
    await expect(revoke()).resolves.toMatchObject({
      result: 'ALREADY_REVOKED',
    });
    const stored = registry.devices.get(TERMINAL) as StoredDevice;
    expect(stored.revokeReason).toBeNull();
  });

  it('anula los códigos que la terminal no ha canjeado', async () => {
    const { revoke, issue, service } = await paired();
    const pending = await issue({ replace: true });
    await revoke();
    await expectAuthError(
      service.pair({ ...pairing(pending.code), terminalId: TERMINAL }),
      'PAIRING_CODE_INVALID',
    );
  });

  it('revoca aunque el comercio esté suspendido o cancelado', async () => {
    const { revoke, registry } = await paired();
    registry.tenant = { ...registry.tenant, status: 'SUSPENDED' };
    await expect(revoke()).resolves.toMatchObject({ result: 'REVOKED' });
  });

  it('exige operador autorizado, terminal UUID y una caja del tenant', async () => {
    const { revoke } = await paired();
    await expectPairingError(
      revoke({ operatorEmail: 'nadie@x.co' }),
      'OPERATOR_NOT_ALLOWED',
    );
    await expectPairingError(revoke({ terminalId: 'caja-1' }), 'INVALID_INPUT');
    await expectPairingError(revoke({ tenant: 'otra' }), 'TENANT_NOT_FOUND');
    await expectPairingError(
      revoke({ terminalId: '0193a5c2-0000-7000-8000-000000000000' }),
      'DEVICE_NOT_FOUND',
    );
    await expectPairingError(
      revoke({ reason: 'x'.repeat(501) }),
      'INVALID_INPUT',
    );
  });

  it('rehabilitar: se empareja de nuevo, pero solo con su base local', async () => {
    const { revoke, issue, service, registry } = await paired();
    await revoke();
    // Ya no está activa: no hace falta --replace.
    const { code } = await issue();
    // Sin base local reiniciaría local_seq y los consecutivos (reglas 3 y 6).
    await expectAuthError(service.pair(pairing(code)), 'PAIRING_CODE_INVALID');
    expect(registry.codes.at(-1)?.usedAt).toBeNull();
    const again = await service.pair({
      ...pairing(code),
      terminalId: TERMINAL,
    });
    const stored = registry.devices.get(TERMINAL) as StoredDevice;
    expect(stored.revokedAt).toBeNull();
    await expect(
      service.issueToken({ ...again, appVersion: '0.1.0' }),
    ).resolves.toBeDefined();
  });
});

describe('DeviceAuthService.pair con una base local desactualizada', () => {
  async function revokedWithHistory(confirmed: bigint) {
    const ctx = setup();
    await ctx.service.pair(pairing((await ctx.issue()).code));
    await ctx.revoke();
    ctx.progress.confirmed.set(TERMINAL, confirmed);
    const { code } = await ctx.issue();
    return { ...ctx, code };
  }

  it('rechaza una base que va atrás de lo recibido, sin gastar el código', async () => {
    const { service, code, registry } = await revokedWithHistory(40n);
    const promise = service.pair({
      ...pairing(code),
      terminalId: TERMINAL,
      lastLocalSeq: 39,
    });
    await expectAuthError(promise, 'LOCAL_DATA_STALE');
    await promise.catch((error: DeviceAuthError) =>
      expect(error.reason).toContain('local_seq 39, el servidor ya recibió 40'),
    );
    expect(registry.codes.at(-1)?.usedAt).toBeNull();
    // Con la base al día, el mismo código sirve.
    await expect(
      service.pair({
        ...pairing(code),
        terminalId: TERMINAL,
        lastLocalSeq: 40,
      }),
    ).resolves.toMatchObject({ deviceId: TERMINAL });
  });

  it('acepta una base adelante de lo recibido (vendió sin red después)', async () => {
    const { service, code } = await revokedWithHistory(40n);
    await expect(
      service.pair({
        ...pairing(code),
        terminalId: TERMINAL,
        lastLocalSeq: 55,
      }),
    ).resolves.toMatchObject({ deviceId: TERMINAL });
  });

  it('aplica igual a un código de --replace', async () => {
    const ctx = setup();
    await ctx.service.pair(pairing((await ctx.issue()).code));
    ctx.progress.confirmed.set(TERMINAL, 10n);
    const { code } = await ctx.issue({ replace: true });
    await expectAuthError(
      ctx.service.pair({
        ...pairing(code),
        terminalId: TERMINAL,
        lastLocalSeq: 3,
      }),
      'LOCAL_DATA_STALE',
    );
  });

  it('sin historial en el servidor no hay con qué comparar', async () => {
    const { service, code, progress } = await revokedWithHistory(0n);
    progress.confirmed.clear();
    await expect(
      service.pair({ ...pairing(code), terminalId: TERMINAL, lastLocalSeq: 0 }),
    ).resolves.toMatchObject({ deviceId: TERMINAL });
  });

  it('una caja de una versión anterior (sin lastLocalSeq) pasa sin verificar', async () => {
    const { service, code } = await revokedWithHistory(40n);
    await expect(
      service.pair({ ...pairing(code), terminalId: TERMINAL }),
    ).resolves.toMatchObject({ deviceId: TERMINAL });
  });

  it('rechaza un lastLocalSeq mal formado', async () => {
    const { service, code } = await revokedWithHistory(40n);
    for (const lastLocalSeq of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await expectAuthError(
        service.pair({ ...pairing(code), terminalId: TERMINAL, lastLocalSeq }),
        'PAIRING_CODE_INVALID',
      );
    }
  });

  it('un código de otra terminal sigue siendo TERMINAL_MISMATCH, no se consulta el avance', async () => {
    const { service, code, progress } = await revokedWithHistory(40n);
    let consulted = false;
    progress.lastConfirmedSeq = async () => {
      consulted = true;
      return 40n;
    };
    await expectAuthError(
      service.pair({
        ...pairing(code),
        terminalId: '0193a5c2-0000-7000-8000-000000000000',
        lastLocalSeq: 1,
      }),
      'PAIRING_CODE_INVALID',
    );
    expect(consulted).toBe(false);
  });
});
