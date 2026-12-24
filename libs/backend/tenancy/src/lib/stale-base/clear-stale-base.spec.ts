import {
  clearStaleBase,
  type ClearOutcome,
  type ClearStaleBaseInput,
  ClearStaleBaseError,
  type StaleBaseClearance,
  StaleBaseClearanceStore,
} from './clear-stale-base';

const TENANT = '0193a5c2-7b1e-7c3a-9d2f-4e5a6b7c8d9e';
const DEVICE = '0193a5c2-8c2f-7d4b-8e3a-5f6b7c8d9e0f';
const STAFF = '0193a5c2-9d30-7e5c-9f4b-6a7b8c9d0e1f';
const NOW = new Date('2026-12-24T15:00:00Z');

class InMemoryStore extends StaleBaseClearanceStore {
  device: 'ACTIVE' | 'REVOKED' | null = 'ACTIVE';
  clearances: StaleBaseClearance[] = [];

  async findTenant(idOrSlug: string) {
    return idOrSlug === TENANT || idOrSlug === 'tienda-sol'
      ? { id: TENANT, slug: 'tienda-sol' }
      : null;
  }
  async findStaff(email: string) {
    return email === 'soporte@marjo.co' ? STAFF : null;
  }
  async clear(c: StaleBaseClearance): Promise<ClearOutcome> {
    if (c.deviceId !== DEVICE || c.tenantId !== TENANT || !this.device) {
      return { outcome: 'NOT_FOUND' };
    }
    if (this.device === 'REVOKED') return { outcome: 'REVOKED' };
    this.clearances.push(c);
    // La hora la pone la base, no quien corre el comando.
    return { outcome: 'CLEARED', clearedAt: NOW };
  }
}

function run(store: InMemoryStore, overrides: Partial<ClearStaleBaseInput> = {}) {
  return clearStaleBase(
    store,
    {
      tenant: 'tienda-sol',
      terminalId: DEVICE,
      operatorEmail: 'soporte@marjo.co',
      reason: '  Falso positivo revisado  ',
      ...overrides,
    },
  );
}

async function expectError(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toBeInstanceOf(ClearStaleBaseError);
  await promise.catch((e: ClearStaleBaseError) => expect(e.code).toBe(code));
}

describe('clearStaleBase', () => {
  it('registra quién, cuándo y por qué', async () => {
    const store = new InMemoryStore();
    await expect(run(store)).resolves.toEqual({
      tenantId: TENANT,
      slug: 'tienda-sol',
      terminalId: DEVICE,
      clearedAt: NOW,
    });
    expect(store.clearances).toEqual([
      {
        tenantId: TENANT,
        deviceId: DEVICE,
        clearedBy: STAFF,
        reason: 'Falso positivo revisado',
      },
    ]);
  });

  it('solo soporte interno, con motivo y terminal válidos', async () => {
    const store = new InMemoryStore();
    await expectError(
      run(store, { operatorEmail: 'duena@tienda.co' }),
      'OPERATOR_NOT_ALLOWED',
    );
    await expectError(run(store, { reason: '   ' }), 'INVALID_INPUT');
    await expectError(run(store, { reason: 'x'.repeat(501) }), 'INVALID_INPUT');
    await expectError(run(store, { terminalId: 'caja-1' }), 'INVALID_INPUT');
    await expectError(run(store, { tenant: 'otra' }), 'TENANT_NOT_FOUND');
    expect(store.clearances).toHaveLength(0);
  });

  it('caja de otro tenant, inexistente o revocada: no registra nada', async () => {
    const store = new InMemoryStore();
    await expectError(
      run(store, { terminalId: '0193a5c2-0000-7000-8000-000000000000' }),
      'DEVICE_NOT_FOUND',
    );
    store.device = 'REVOKED';
    await expectError(run(store), 'DEVICE_REVOKED');
    expect(store.clearances).toHaveLength(0);
  });
});
