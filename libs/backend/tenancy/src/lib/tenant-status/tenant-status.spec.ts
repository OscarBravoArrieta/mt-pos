import type { TenantStatus } from '../../generated/control-plane/client';
import {
  setTenantStatus,
  type SetTenantStatusInput,
  type TenantStatusChangeRecord,
  TenantStatusError,
  TenantStatusStore,
} from './tenant-status';

const TENANT = '0193a5c2-7b1e-7c3a-9d2f-4e5a6b7c8d9e';
const STAFF = '0193a5c2-9d30-7e5c-9f4b-6a7b8c9d0e1f';
const NOW = new Date('2026-12-14T15:00:00Z');

class InMemoryStore extends TenantStatusStore {
  status: TenantStatus = 'ACTIVE';
  changes: TenantStatusChangeRecord[] = [];
  /** Simula que otro operador cambió el estado entre la lectura y el cambio. */
  raced = false;

  async findTenant(idOrSlug: string) {
    return idOrSlug === TENANT || idOrSlug === 'tienda-sol'
      ? { id: TENANT, slug: 'tienda-sol', status: this.status }
      : null;
  }
  async findStaff(email: string) {
    return email === 'soporte@marjo.co' ? STAFF : null;
  }
  async changeStatus(c: TenantStatusChangeRecord) {
    if (this.raced || this.status !== c.from) return false;
    this.status = c.to;
    this.changes.push(c);
    return true;
  }
}

function run(
  store: InMemoryStore,
  overrides: Partial<SetTenantStatusInput> = {},
) {
  return setTenantStatus(
    store,
    {
      tenant: 'tienda-sol',
      status: 'SUSPENDED',
      operatorEmail: 'soporte@marjo.co',
      reason: 'Factura de noviembre sin pagar',
      ...overrides,
    },
    () => NOW,
  );
}

async function expectError(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toBeInstanceOf(TenantStatusError);
  await promise.catch((e: TenantStatusError) => expect(e.code).toBe(code));
}

describe('setTenantStatus', () => {
  it('suspende y registra quién, cuándo y por qué', async () => {
    const store = new InMemoryStore();
    await expect(run(store)).resolves.toEqual({
      outcome: 'CHANGED',
      tenantId: TENANT,
      slug: 'tienda-sol',
      from: 'ACTIVE',
      to: 'SUSPENDED',
    });
    expect(store.changes).toEqual([
      {
        tenantId: TENANT,
        from: 'ACTIVE',
        to: 'SUSPENDED',
        reason: 'Factura de noviembre sin pagar',
        changedBy: STAFF,
        now: NOW,
      },
    ]);
  });

  it('reactiva un comercio suspendido', async () => {
    const store = new InMemoryStore();
    store.status = 'SUSPENDED';
    await expect(
      run(store, { status: 'ACTIVE', reason: 'Pago recibido' }),
    ).resolves.toMatchObject({ outcome: 'CHANGED', to: 'ACTIVE' });
    expect(store.status).toBe('ACTIVE');
  });

  it('es idempotente: el mismo estado no registra nada', async () => {
    const store = new InMemoryStore();
    store.status = 'SUSPENDED';
    await expect(run(store)).resolves.toMatchObject({ outcome: 'UNCHANGED' });
    expect(store.changes).toHaveLength(0);
  });

  it('solo pasa entre ACTIVE y SUSPENDED', async () => {
    for (const status of ['CANCELLED', 'PROVISIONING'] as TenantStatus[]) {
      const store = new InMemoryStore();
      store.status = status;
      await expectError(run(store), 'TRANSITION_NOT_ALLOWED');
    }
    for (const status of ['CANCELLED', 'PROVISIONING', 'suspended']) {
      await expectError(run(new InMemoryStore(), { status }), 'INVALID_INPUT');
    }
  });

  it('exige soporte interno y un motivo', async () => {
    const store = new InMemoryStore();
    await expectError(
      run(store, { operatorEmail: 'dueno@tienda.co' }),
      'OPERATOR_NOT_ALLOWED',
    );
    await expectError(run(store, { reason: '   ' }), 'INVALID_INPUT');
    await expectError(run(store, { reason: 'x'.repeat(501) }), 'INVALID_INPUT');
    await expectError(run(store, { tenant: 'otra' }), 'TENANT_NOT_FOUND');
    expect(store.status).toBe('ACTIVE');
  });

  it('si otro cambió el estado entretanto, no pisa ese cambio', async () => {
    const store = new InMemoryStore();
    store.raced = true;
    await expectError(run(store), 'TRANSITION_NOT_ALLOWED');
    expect(store.changes).toHaveLength(0);
  });
});
