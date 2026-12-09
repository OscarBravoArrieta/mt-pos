/**
 * Puertos del alta de tenants. El job depende de estas interfaces; las
 * implementaciones reales están en `prisma-provisioning-store.ts` y
 * `neon-client.ts`, y las pruebas usan versiones en memoria.
 */
import type {
  BusinessType,
  TenantStatus,
} from '../../generated/control-plane/enums';

export interface NewTenant {
  /** Identificador corto para URLs y soporte: minúsculas, dígitos y guiones. */
  readonly slug: string;
  readonly legalName: string;
  /** Sin puntos, guiones ni dígito de verificación. */
  readonly nit: string;
  readonly nitDv: string;
  readonly businessType: BusinessType;
  readonly contactEmail: string;
  readonly contactPhone?: string;
}

export interface ExistingTenant {
  readonly id: string;
  readonly slug: string;
  readonly nit: string;
  readonly status: TenantStatus;
  /** Null mientras el proyecto de Neon no esté registrado. */
  readonly database: { readonly schemaVersion: string | null } | null;
}

export interface TenantDatabaseRecord {
  readonly neonProjectId: string;
  readonly neonBranchId?: string;
  readonly region: string;
  readonly pooledUrlEncrypted: string;
  readonly directUrlEncrypted: string;
  readonly minComputeUnits: number;
  readonly maxComputeUnits: number;
}

export interface ProvisioningStore {
  /** Tenants que ya usan ese slug o ese NIT (a lo sumo dos). */
  findBySlugOrNit(
    slug: string,
    nit: string,
  ): Promise<readonly ExistingTenant[]>;
  /** Crea el tenant en `PROVISIONING` y devuelve su id. */
  createTenant(tenant: NewTenant): Promise<string>;
  attachDatabase(tenantId: string, record: TenantDatabaseRecord): Promise<void>;
  recordSchemaVersion(
    tenantId: string,
    version: string,
    at: Date,
  ): Promise<void>;
  /** `PROVISIONING` → `ACTIVE`. */
  activate(tenantId: string): Promise<void>;
}
