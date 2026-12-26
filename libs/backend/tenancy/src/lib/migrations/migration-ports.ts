/**
 * Puertos del job de migraciones por oleadas. El orquestador
 * (`TenantMigrationJob`) no sabe de Prisma, Postgres ni procesos: así se
 * prueba sin bases de datos.
 */
import type {
  MigrationState,
  TenantStatus,
} from '../../generated/control-plane/client';

/** Tenant con base, candidato a migrar. */
export interface MigrationTarget {
  readonly tenantId: string;
  readonly status: TenantStatus;
  /** Última migración registrada en el plano de control. */
  readonly schemaVersion: string | null;
}

export interface PlannedTenant {
  readonly tenantId: string;
  /** 1 = canario, 2 = resto. */
  readonly wave: 1 | 2;
  /** `SKIPPED` si ya estaba en la versión objetivo. */
  readonly state: Extract<MigrationState, 'PENDING' | 'SKIPPED'>;
}

export interface TenantOutcome {
  readonly state: Extract<MigrationState, 'SUCCEEDED' | 'FAILED'>;
  readonly startedAt: Date;
  readonly finishedAt: Date;
  readonly durationMs: number;
  /** Sin URLs ni hosts (regla 13). */
  readonly error?: string;
  /** Datos por revisar hallados después de migrar (`tenant-data-review.ts`). */
  readonly reviewFindings?: readonly string[];
}

/** Plano de control: tenants, corridas y versión de esquema. */
export interface MigrationStore {
  listTargets(): Promise<readonly MigrationTarget[]>;
  /** Corridas sin terminar (otra en curso o una que se cayó). */
  unfinishedRuns(): Promise<readonly { id: string; startedAt: Date }[]>;
  /**
   * Qué le falta al plano de control para registrar la corrida (p. ej. una
   * migración suya sin aplicar), o `null`. Se mira antes de tocar bases.
   */
  schemaProblem(): Promise<string | null>;
  createRun(input: {
    readonly targetVersion: string;
    readonly description: string | null;
    readonly startedBy: string;
    readonly tenants: readonly PlannedTenant[];
  }): Promise<string>;
  markRunning(runId: string, tenantId: string, at: Date): Promise<void>;
  markFinished(
    runId: string,
    tenantId: string,
    outcome: TenantOutcome,
  ): Promise<void>;
  /** Pasa a `SKIPPED` lo que quedó `PENDING` al detenerse (no los `RUNNING`). Devuelve cuántos. */
  skipPending(runId: string): Promise<number>;
  recordSchemaVersion(
    tenantId: string,
    version: string,
    at: Date,
  ): Promise<void>;
  finishRun(runId: string, at: Date): Promise<void>;
}

export interface DeployResult {
  readonly ok: boolean;
  /** Código de Prisma si lo hubo (p. ej. `P1001`). */
  readonly code?: string;
  /** Mensaje ya limpio de URLs y hosts. */
  readonly message?: string;
}

/** Aplica y verifica migraciones en la base de un tenant. */
export interface MigrationApplier {
  deploy(directUrl: string): Promise<DeployResult>;
  /** Migraciones terminadas en la base (`_prisma_migrations`). */
  appliedMigrations(directUrl: string): Promise<ReadonlySet<string>>;
}

/** Lo del job por oleadas: aplicar, verificar y revisar los datos. */
export interface MigrationRunner extends MigrationApplier {
  /**
   * Datos que alguien debe revisar (`TENANT_DATA_CHECKS`), una línea por
   * hallazgo. Se llama después de migrar y verificar.
   */
  reviewData(directUrl: string): Promise<readonly string[]>;
}

/** La cadena directa de un tenant (`ControlPlaneTenantResolver`). */
export interface DirectUrlResolver {
  resolveDirectDatabaseUrl(tenantId: string): Promise<string>;
}
