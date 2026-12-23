import { randomBytes } from 'node:crypto';
import { ConnectionCipher } from '../connection-cipher';
import type {
  DeployResult,
  MigrationApplier,
} from '../migrations/migration-ports';
import {
  type CreateNeonProject,
  NeonApiError,
  type NeonProjectRef,
  type NeonProjects,
} from './neon-client';
import type {
  ExistingTenant,
  NewTenant,
  ProvisioningStore,
  TenantDatabaseRecord,
} from './provisioning-ports';
import {
  neonProjectName,
  type ProvisioningConfig,
  ProvisioningError,
  TenantProvisioningJob,
} from './tenant-provisioning-job';

const MIGRATIONS = ['20261130215437_init', '20261130220702_sync_rejection'];
const TARGET = MIGRATIONS[1];

const INPUT: NewTenant = {
  slug: 'tienda-sol',
  legalName: 'Tienda El Sol SAS',
  nit: '800197268',
  nitDv: '4',
  businessType: 'MINIMARKET',
  contactEmail: 'Admin@TiendaSol.co',
};

const CONFIG: ProvisioningConfig = {
  regionId: 'aws-us-east-2',
  projectsLimit: 100,
  minComputeUnits: 0.25,
  maxComputeUnits: 0.25,
  migrations: MIGRATIONS,
};

interface Row {
  id: string;
  tenant: NewTenant;
  status: ExistingTenant['status'];
  database: (TenantDatabaseRecord & { schemaVersion: string | null }) | null;
}

class FakeStore implements ProvisioningStore {
  rows: Row[] = [];
  private seq = 0;
  async findBySlugOrNit(slug: string, nit: string) {
    return this.rows
      .filter((r) => r.tenant.slug === slug || r.tenant.nit === nit)
      .map((r) => ({
        id: r.id,
        slug: r.tenant.slug,
        nit: r.tenant.nit,
        status: r.status,
        database: r.database && { schemaVersion: r.database.schemaVersion },
      }));
  }
  async createTenant(tenant: NewTenant) {
    const id = `0190b6a1-0000-7000-8000-${String(++this.seq).padStart(12, '0')}`;
    this.rows.push({ id, tenant, status: 'PROVISIONING', database: null });
    return id;
  }
  async attachDatabase(tenantId: string, record: TenantDatabaseRecord) {
    this.row(tenantId).database = { ...record, schemaVersion: null };
  }
  async recordSchemaVersion(tenantId: string, version: string) {
    const db = this.row(tenantId).database;
    if (db) db.schemaVersion = version;
  }
  async activate(tenantId: string) {
    this.row(tenantId).status = 'ACTIVE';
  }
  row(id: string): Row {
    const row = this.rows.find((r) => r.id === id);
    if (!row) throw new Error('no existe');
    return row;
  }
}

class FakeNeon implements NeonProjects {
  projects: NeonProjectRef[] = [];
  count = 3;
  created: CreateNeonProject[] = [];
  createError?: Error;
  failOn?: 'count' | 'wait' | 'uri';
  async countProjects() {
    if (this.failOn === 'count')
      throw new NeonApiError(500, undefined, 'Neon 500');
    return this.count;
  }
  async findProjectByName(name: string) {
    return this.projects.find((p) => p.name === name) ?? null;
  }
  async createProject(options: CreateNeonProject) {
    if (this.createError) throw this.createError;
    this.created.push(options);
    const project = {
      id: `proj-${this.projects.length + 1}`,
      name: options.name,
      branchId: 'br-1',
    };
    this.projects.push(project);
    return project;
  }
  async waitForOperations() {
    if (this.failOn === 'wait')
      throw new NeonApiError(
        200,
        undefined,
        'La operación start_compute falló',
      );
  }
  async connectionUri(projectId: string, pooled: boolean) {
    if (this.failOn === 'uri') throw new Error('sin red');
    const host = pooled
      ? 'ep-x-pooler.us-east-2.aws.neon.tech'
      : 'ep-x.us-east-2.aws.neon.tech';
    return `postgresql://neondb_owner:clave-${projectId}@${host}/neondb?sslmode=require`;
  }
}

class FakeRunner implements MigrationApplier {
  deploys = 0;
  result: DeployResult = { ok: true };
  async deploy() {
    this.deploys++;
    return this.result;
  }
  async appliedMigrations() {
    return new Set(this.result.ok ? MIGRATIONS : []);
  }
}

function setup() {
  const store = new FakeStore();
  const neon = new FakeNeon();
  const runner = new FakeRunner();
  const cipher = new ConnectionCipher({
    keys: new Map([['k1', randomBytes(32)]]),
    activeKeyId: 'k1',
  });
  const resolved: string[] = [];
  const log: string[] = [];
  const job = new TenantProvisioningJob(
    {
      store,
      neon,
      cipher,
      runner,
      resolver: {
        async resolveDirectDatabaseUrl(tenantId) {
          resolved.push(tenantId);
          const encrypted = store.row(tenantId).database?.directUrlEncrypted;
          if (!encrypted) throw new Error('sin base');
          return cipher.decrypt(encrypted, { tenantId, kind: 'direct' });
        },
      },
      log: (line) => log.push(line),
      migrationOptions: { sleep: async () => undefined },
    },
    CONFIG,
  );
  return { store, neon, runner, cipher, job, resolved, log };
}

async function rejection(
  promise: Promise<unknown>,
): Promise<ProvisioningError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ProvisioningError) return error;
    throw error;
  }
  throw new Error('No falló');
}

describe('TenantProvisioningJob', () => {
  it('alta completa: tenant, proyecto, cadenas cifradas, migración y ACTIVE', async () => {
    const { store, neon, runner, cipher, job } = setup();
    const report = await job.provision(INPUT);
    expect(report).toMatchObject({ outcome: 'CREATED', schemaVersion: TARGET });
    const row = store.row(report.tenantId);
    expect(row.status).toBe('ACTIVE');
    expect(row.tenant.contactEmail).toBe('admin@tiendasol.co');
    expect(neon.created).toEqual([
      {
        name: neonProjectName(report.tenantId),
        regionId: 'aws-us-east-2',
        minComputeUnits: 0.25,
        maxComputeUnits: 0.25,
      },
    ]);
    const db = row.database;
    expect(db).toMatchObject({
      neonProjectId: 'proj-1',
      neonBranchId: 'br-1',
      schemaVersion: TARGET,
    });
    // Cifradas, ligadas al tenant y al tipo; nunca en claro.
    expect(db?.pooledUrlEncrypted).toMatch(/^v1:k1:/);
    expect(db?.pooledUrlEncrypted).not.toContain('clave');
    expect(
      cipher.decrypt(db?.pooledUrlEncrypted ?? '', {
        tenantId: report.tenantId,
        kind: 'pooled',
      }),
    ).toContain('-pooler.');
    expect(
      cipher.decrypt(db?.directUrlEncrypted ?? '', {
        tenantId: report.tenantId,
        kind: 'direct',
      }),
    ).not.toContain('-pooler.');
    expect(runner.deploys).toBe(1);
  });

  it('sin cupo en Neon no crea nada', async () => {
    const { store, neon, job } = setup();
    neon.count = 100;
    const error = await rejection(job.provision(INPUT));
    expect(error.code).toBe('PROJECTS_LIMIT');
    expect(error.message).toContain('No se creó nada');
    expect(store.rows).toEqual([]);
    expect(neon.created).toEqual([]);
  });

  it('avisa cuando quedan pocos proyectos', async () => {
    const { neon, job, log } = setup();
    neon.count = 92;
    await job.provision(INPUT);
    expect(log.some((l) => l.includes('quedan 7 proyectos libres'))).toBe(true);
  });

  it('un 422 tardío deja el tenant en PROVISIONING y el reintento lo completa', async () => {
    const { store, neon, job } = setup();
    neon.createError = new NeonApiError(
      422,
      'PROJECTS_LIMIT_EXCEEDED',
      'Neon 422 PROJECTS_LIMIT_EXCEEDED en POST /projects: organization projects limit of 100 exceeded',
    );
    const error = await rejection(job.provision(INPUT));
    expect(error.code).toBe('PROJECTS_LIMIT');
    expect(error.message).toContain('quedó en PROVISIONING sin base');
    expect(store.rows[0]).toMatchObject({
      status: 'PROVISIONING',
      database: null,
    });

    neon.createError = undefined;
    const report = await job.provision(INPUT);
    expect(report.outcome).toBe('RESUMED');
    expect(report.tenantId).toBe(store.rows[0].id);
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0].status).toBe('ACTIVE');
  });

  it('reutiliza el proyecto de Neon si ya existía (respuesta perdida)', async () => {
    const { store, neon, job } = setup();
    neon.failOn = 'wait';
    expect((await rejection(job.provision(INPUT))).code).toBe('NEON_FAILED');
    expect(neon.created).toHaveLength(1);

    neon.failOn = undefined;
    const report = await job.provision(INPUT);
    expect(report.outcome).toBe('RESUMED');
    expect(neon.created).toHaveLength(1); // no creó otro
    expect(store.row(report.tenantId).database?.neonProjectId).toBe('proj-1');
  });

  it('si la migración falla, el reintento solo migra', async () => {
    const { store, neon, runner, job } = setup();
    runner.result = {
      ok: false,
      code: 'P3018',
      message: 'Error: P3018: falló la migración',
    };
    const error = await rejection(job.provision(INPUT));
    expect(error.code).toBe('MIGRATION_FAILED');
    expect(error.message).toContain('P3018: falló la migración');
    expect(store.rows[0].status).toBe('PROVISIONING');
    expect(store.rows[0].database?.schemaVersion).toBeNull();

    runner.result = { ok: true };
    const report = await job.provision(INPUT);
    expect(report.outcome).toBe('RESUMED');
    expect(neon.created).toHaveLength(1);
    expect(store.row(report.tenantId)).toMatchObject({
      status: 'ACTIVE',
      database: { schemaVersion: TARGET },
    });
  });

  it('un tenant ya activo no se toca', async () => {
    const { neon, runner, job } = setup();
    const first = await job.provision(INPUT);
    const again = await job.provision(INPUT);
    expect(again).toEqual({
      tenantId: first.tenantId,
      outcome: 'ALREADY_EXISTS',
      schemaVersion: TARGET,
    });
    expect(neon.created).toHaveLength(1);
    expect(runner.deploys).toBe(1);
  });

  it('slug o NIT de otro tenant es conflicto; cancelado no se reactiva', async () => {
    const { store, job } = setup();
    await job.provision(INPUT);
    expect(
      (
        await rejection(
          job.provision({ ...INPUT, nit: '890903938', nitDv: '8' }),
        )
      ).message,
    ).toContain('slug tienda-sol ya es de otro tenant');
    expect(
      (await rejection(job.provision({ ...INPUT, slug: 'otra' }))).message,
    ).toContain('El NIT ya es de otro tenant');
    store.rows[0].status = 'CANCELLED';
    expect((await rejection(job.provision(INPUT))).code).toBe('CANCELLED');
  });

  it('valida los datos antes de tocar nada', async () => {
    const { store, job } = setup();
    const error = await rejection(
      job.provision({
        ...INPUT,
        slug: '-Mala',
        nitDv: '5',
        businessType: 'CASINO' as NewTenant['businessType'],
        contactEmail: 'sin-arroba',
        contactPhone: '12',
      }),
    );
    expect(error.code).toBe('INVALID_INPUT');
    for (const part of [
      'slug',
      'dígito de verificación',
      'tipo de negocio',
      'correo',
      'teléfono',
    ]) {
      expect(error.message).toContain(part);
    }
    expect(store.rows).toEqual([]);
  });

  it('los errores de Neon salen sin cadenas de conexión', async () => {
    const { job, neon } = setup();
    neon.failOn = 'count';
    const error = await rejection(job.provision(INPUT));
    expect(error.code).toBe('NEON_FAILED');
    expect(error.message).toContain('contar proyectos');
  });

  it('rechaza una configuración inválida', () => {
    const { store, neon, runner, cipher } = setup();
    const deps = {
      store,
      neon,
      runner,
      cipher,
      resolver: { resolveDirectDatabaseUrl: async () => '' },
    };
    expect(
      () => new TenantProvisioningJob(deps, { ...CONFIG, projectsLimit: 0 }),
    ).toThrow(ProvisioningError);
    expect(
      () =>
        new TenantProvisioningJob(deps, { ...CONFIG, maxComputeUnits: 0.1 }),
    ).toThrow('Cómputo');
    expect(
      () => new TenantProvisioningJob(deps, { ...CONFIG, migrations: [] }),
    ).toThrow('migraciones');
  });
});
