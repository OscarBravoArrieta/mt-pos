/**
 * `ProvisioningStore` real sobre el cliente Prisma del plano de control.
 */
import type { PrismaClient as ControlPlanePrismaClient } from '../../generated/control-plane/client';
import type {
  ExistingTenant,
  NewTenant,
  ProvisioningStore,
  TenantDatabaseRecord,
} from './provisioning-ports';

export class PrismaProvisioningStore implements ProvisioningStore {
  constructor(private readonly db: ControlPlanePrismaClient) {}

  async findBySlugOrNit(
    slug: string,
    nit: string,
  ): Promise<readonly ExistingTenant[]> {
    const rows = await this.db.tenant.findMany({
      where: { OR: [{ slug }, { nit }] },
      select: {
        id: true,
        slug: true,
        nit: true,
        status: true,
        database: { select: { schemaVersion: true } },
      },
    });
    return rows;
  }

  async createTenant(tenant: NewTenant): Promise<string> {
    const created = await this.db.tenant.create({
      data: {
        slug: tenant.slug,
        legalName: tenant.legalName,
        nit: tenant.nit,
        nitDv: tenant.nitDv,
        businessType: tenant.businessType,
        contactEmail: tenant.contactEmail,
        contactPhone: tenant.contactPhone ?? null,
        status: 'PROVISIONING',
      },
      select: { id: true },
    });
    return created.id;
  }

  async attachDatabase(
    tenantId: string,
    record: TenantDatabaseRecord,
  ): Promise<void> {
    await this.db.tenantDatabase.create({
      data: {
        tenantId,
        neonProjectId: record.neonProjectId,
        neonBranchId: record.neonBranchId ?? null,
        region: record.region,
        pooledUrlEncrypted: record.pooledUrlEncrypted,
        directUrlEncrypted: record.directUrlEncrypted,
        minComputeUnits: record.minComputeUnits,
        maxComputeUnits: record.maxComputeUnits,
      },
    });
  }

  async recordSchemaVersion(
    tenantId: string,
    version: string,
    at: Date,
  ): Promise<void> {
    await this.db.tenantDatabase.update({
      where: { tenantId },
      data: { schemaVersion: version, lastMigratedAt: at },
    });
  }

  async activate(tenantId: string): Promise<void> {
    // Solo desde PROVISIONING: nunca reactiva un tenant suspendido o cancelado.
    const { count } = await this.db.tenant.updateMany({
      where: { id: tenantId, status: 'PROVISIONING' },
      data: { status: 'ACTIVE' },
    });
    if (count !== 1) {
      throw new Error(`El tenant ${tenantId} ya no está en PROVISIONING`);
    }
  }
}
