import { randomBytes } from 'node:crypto';
import type { TenantStatus } from '../generated/control-plane/client';
import { ConnectionCipher, ConnectionSecretError } from './connection-cipher';
import { createControlPlanePrisma } from './control-plane-prisma';
import {
  ControlPlaneTenantResolver,
  TenantResolutionError,
} from './control-plane-tenant.resolver';
import { TenantDirectory, type TenantDatabaseRecord } from './tenant-directory';

// Cadenas de ejemplo, no reales.
const POOLED_URL =
  'postgresql://app:secret@ep-ejemplo-pooler.example.neon.tech/neondb?sslmode=require';
const DIRECT_URL =
  'postgresql://app:secret@ep-ejemplo.example.neon.tech/neondb?sslmode=require';
const TENANT = '0190b6a1-0000-7000-8000-000000000001';
const OTHER = '0190b6a1-0000-7000-8000-000000000002';

const cipher = new ConnectionCipher({
  keys: new Map([['k1', randomBytes(32)]]),
  activeKeyId: 'k1',
});

function record(tenantId: string, status: TenantStatus): TenantDatabaseRecord {
  return {
    status,
    pooledUrlEncrypted: cipher.encrypt(POOLED_URL, {
      tenantId,
      kind: 'pooled',
    }),
    directUrlEncrypted: cipher.encrypt(DIRECT_URL, {
      tenantId,
      kind: 'direct',
    }),
  };
}

class FakeDirectory extends TenantDirectory {
  readonly lookups: string[] = [];
  constructor(private readonly rows: Record<string, TenantDatabaseRecord>) {
    super();
  }
  async findDatabase(tenantId: string) {
    this.lookups.push(tenantId);
    return this.rows[tenantId] ?? null;
  }
}

async function errorOf(run: () => Promise<unknown>): Promise<Error> {
  try {
    await run();
  } catch (error) {
    return error as Error;
  }
  throw new Error('Se esperaba un error');
}

describe('ControlPlaneTenantResolver', () => {
  it('descifra la cadena con pooler y fija sslmode=verify-full', async () => {
    const resolver = new ControlPlaneTenantResolver(
      new FakeDirectory({ [TENANT]: record(TENANT, 'ACTIVE') }),
      cipher,
    );
    const url = new URL(await resolver.resolveDatabaseUrl(TENANT));
    expect(url.hostname).toBe('ep-ejemplo-pooler.example.neon.tech');
    expect(url.searchParams.get('sslmode')).toBe('verify-full');
  });

  it('la cadena directa es otra y solo sale por su método', async () => {
    const resolver = new ControlPlaneTenantResolver(
      new FakeDirectory({ [TENANT]: record(TENANT, 'ACTIVE') }),
      cipher,
    );
    const url = new URL(await resolver.resolveDirectDatabaseUrl(TENANT));
    expect(url.hostname).toBe('ep-ejemplo.example.neon.tech');
    expect(url.searchParams.get('sslmode')).toBe('verify-full');
  });

  it('aplica la tabla de estados', async () => {
    const statuses: TenantStatus[] = [
      'PROVISIONING',
      'ACTIVE',
      'SUSPENDED',
      'CANCELLED',
    ];
    const expected: Record<TenantStatus, [string, string]> = {
      // [pooled, direct]: 'ok' o el código de error
      PROVISIONING: ['TENANT_NOT_READY', 'ok'],
      ACTIVE: ['ok', 'ok'],
      SUSPENDED: ['ok', 'ok'],
      CANCELLED: ['TENANT_CANCELLED', 'TENANT_CANCELLED'],
    };
    for (const status of statuses) {
      const resolver = new ControlPlaneTenantResolver(
        new FakeDirectory({ [TENANT]: record(TENANT, status) }),
        cipher,
      );
      const outcome = async (run: () => Promise<string>) => {
        try {
          await run();
          return 'ok';
        } catch (error) {
          return (error as TenantResolutionError).code;
        }
      };
      expect([
        await outcome(() => resolver.resolveDatabaseUrl(TENANT)),
        await outcome(() => resolver.resolveDirectDatabaseUrl(TENANT)),
      ]).toEqual(expected[status]);
    }
  });

  it('un tenant desconocido falla sin revelar nada', async () => {
    const resolver = new ControlPlaneTenantResolver(
      new FakeDirectory({}),
      cipher,
    );
    const error = await errorOf(() => resolver.resolveDatabaseUrl(TENANT));
    expect(error).toBeInstanceOf(TenantResolutionError);
    expect((error as TenantResolutionError).code).toBe('UNKNOWN_TENANT');
  });

  it('un id que no es UUID no llega a la base', async () => {
    const directory = new FakeDirectory({});
    const resolver = new ControlPlaneTenantResolver(directory, cipher);
    for (const id of ['poc', '', "x' or 1=1 --", `${TENANT} `]) {
      const error = await errorOf(() => resolver.resolveDatabaseUrl(id));
      expect((error as TenantResolutionError).code).toBe('INVALID_TENANT_ID');
    }
    expect(directory.lookups).toEqual([]);
  });

  it('una cadena cifrada para otro tenant no sirve', async () => {
    // Fila de OTHER copiada a TENANT (error de datos o manipulación).
    const resolver = new ControlPlaneTenantResolver(
      new FakeDirectory({ [TENANT]: record(OTHER, 'ACTIVE') }),
      cipher,
    );
    const error = await errorOf(() => resolver.resolveDatabaseUrl(TENANT));
    expect(error).toBeInstanceOf(ConnectionSecretError);
    expect((error as ConnectionSecretError).code).toBe('DECRYPT_FAILED');
  });

  it('ningún error lleva la cadena de conexión', async () => {
    const cases: [Record<string, TenantDatabaseRecord>, string][] = [
      [{}, TENANT],
      [{ [TENANT]: record(TENANT, 'CANCELLED') }, TENANT],
      [{ [TENANT]: record(OTHER, 'ACTIVE') }, TENANT],
      [{}, 'poc'],
    ];
    for (const [rows, id] of cases) {
      const resolver = new ControlPlaneTenantResolver(
        new FakeDirectory(rows),
        cipher,
      );
      const error = await errorOf(() => resolver.resolveDatabaseUrl(id));
      expect(error.message).not.toContain('secret');
      expect(error.message).not.toContain('neon.tech');
    }
  });
});

describe('createControlPlanePrisma', () => {
  it('exige CONTROL_PLANE_DATABASE_URL', () => {
    expect(() => createControlPlanePrisma({})).toThrow(
      'Falta CONTROL_PLANE_DATABASE_URL',
    );
    expect(() =>
      createControlPlanePrisma({ CONTROL_PLANE_DATABASE_URL: '  ' }),
    ).toThrow('Falta CONTROL_PLANE_DATABASE_URL');
  });
});
