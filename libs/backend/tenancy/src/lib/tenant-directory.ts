/**
 * Dónde vive la base de cada tenant, según el plano de control. Es un puerto
 * estrecho para que el resolver se pruebe sin base de datos; la implementación
 * real consulta `TenantDatabase` con el cliente Prisma del plano de control.
 */
import type {
  PrismaClient as ControlPlanePrismaClient,
  TenantStatus,
} from '../generated/control-plane/client';

export interface TenantDatabaseRecord {
  readonly status: TenantStatus;
  /** `v1:...` de `ConnectionCipher`: nunca en claro. */
  readonly pooledUrlEncrypted: string;
  readonly directUrlEncrypted: string;
}

export abstract class TenantDirectory {
  /** `null` si el tenant no existe o aún no tiene base. */
  abstract findDatabase(tenantId: string): Promise<TenantDatabaseRecord | null>;
}

export class PrismaTenantDirectory extends TenantDirectory {
  constructor(private readonly controlPlane: ControlPlanePrismaClient) {
    super();
  }

  async findDatabase(tenantId: string): Promise<TenantDatabaseRecord | null> {
    const row = await this.controlPlane.tenantDatabase.findUnique({
      where: { tenantId },
      select: {
        pooledUrlEncrypted: true,
        directUrlEncrypted: true,
        tenant: { select: { status: true } },
      },
    });
    return row
      ? {
          status: row.tenant.status,
          pooledUrlEncrypted: row.pooledUrlEncrypted,
          directUrlEncrypted: row.directUrlEncrypted,
        }
      : null;
  }
}
