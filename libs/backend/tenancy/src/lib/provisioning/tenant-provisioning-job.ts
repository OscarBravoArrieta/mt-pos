/**
 * Alta de un tenant (`docs/pruebas-de-concepto/neon.md` §7, condición 3).
 *
 * 1. Valida los datos y busca si el slug o el NIT ya existen.
 * 2. Tenant nuevo: comprueba el cupo de proyectos de Neon **antes** de crear
 *    nada y registra el tenant en `PROVISIONING`.
 * 3. Proyecto de Neon `mtpos-<tenantId>`: lo busca por nombre (reintento) o lo
 *    crea, espera a que el cómputo esté listo y guarda las dos cadenas cifradas.
 * 4. Migración inicial con la cadena directa, verificada por nombre.
 * 5. Registra la versión y pasa el tenant a `ACTIVE`.
 *
 * Si algo falla, el tenant queda en `PROVISIONING` y volver a correr el alta
 * con los mismos datos sigue desde el paso pendiente. Nunca borra proyectos de
 * Neon por su cuenta. El nombre del proyecto no lleva datos del cliente.
 */
import { isValidNitCheckDigit } from '@mt-pos/shared-fiscal-co';
import { BusinessType } from '../../generated/control-plane/enums';
import type { ConnectionCipher } from '../connection-cipher';
import {
  applyMigrations,
  type ApplyMigrationsOptions,
} from '../migrations/apply-migrations';
import type {
  DirectUrlResolver,
  MigrationApplier,
} from '../migrations/migration-ports';
import { NeonApiError, type NeonProjects } from './neon-client';
import type {
  ExistingTenant,
  NewTenant,
  ProvisioningStore,
} from './provisioning-ports';

export type ProvisioningErrorCode =
  | 'INVALID_INPUT'
  | 'CONFLICT'
  | 'CANCELLED'
  | 'PROJECTS_LIMIT'
  | 'NEON_FAILED'
  | 'MIGRATION_FAILED';

export class ProvisioningError extends Error {
  override readonly name = 'ProvisioningError';
  constructor(
    readonly code: ProvisioningErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface ProvisioningConfig {
  /** Región de Neon de las bases (la misma donde corre el backend). */
  readonly regionId: string;
  /** Límite de proyectos del plan de Neon (Free y Launch: 100; Scale: 1.000). */
  readonly projectsLimit: number;
  readonly minComputeUnits: number;
  readonly maxComputeUnits: number;
  /** Migraciones del repo, en orden. */
  readonly migrations: readonly string[];
}

export interface ProvisioningDeps {
  readonly store: ProvisioningStore;
  readonly neon: NeonProjects;
  readonly cipher: ConnectionCipher;
  readonly resolver: DirectUrlResolver;
  /** Base nueva: se migra y verifica; no hay datos viejos que revisar. */
  readonly runner: MigrationApplier;
  readonly now?: () => Date;
  readonly log?: (line: string) => void;
  readonly migrationOptions?: ApplyMigrationsOptions;
}

export interface ProvisioningReport {
  readonly tenantId: string;
  /** `CREATED`: alta completa en esta corrida; `RESUMED`: siguió una que había quedado a medias. */
  readonly outcome: 'CREATED' | 'RESUMED' | 'ALREADY_EXISTS';
  readonly schemaVersion: string;
}

/** Aviso cuando quedan pocos proyectos en el plan. */
const LOW_CAPACITY_RATIO = 0.9;

export const neonProjectName = (tenantId: string) => `mtpos-${tenantId}`;

export class TenantProvisioningJob {
  private readonly now: () => Date;
  private readonly log: (line: string) => void;

  constructor(
    private readonly deps: ProvisioningDeps,
    private readonly config: ProvisioningConfig,
  ) {
    this.now = deps.now ?? (() => new Date());
    this.log = deps.log ?? (() => undefined);
    validateConfig(config);
  }

  async provision(input: NewTenant): Promise<ProvisioningReport> {
    const tenant = normalize(input);
    validateTenant(tenant);
    const { store } = this.deps;
    const targetVersion =
      this.config.migrations[this.config.migrations.length - 1];

    const existing = await this.findExisting(tenant);
    if (existing && existing.status !== 'PROVISIONING') {
      this.log(`El tenant ${tenant.slug} ya existe (${existing.status})`);
      return {
        tenantId: existing.id,
        outcome: 'ALREADY_EXISTS',
        schemaVersion: existing.database?.schemaVersion ?? '',
      };
    }

    let tenantId: string;
    if (existing) {
      tenantId = existing.id;
      this.log(`Retomando el alta de ${tenant.slug} (${tenantId})`);
    } else {
      await this.checkCapacity();
      tenantId = await store.createTenant(tenant);
      this.log(
        `Tenant ${tenant.slug} registrado en PROVISIONING (${tenantId})`,
      );
    }

    if (!existing?.database) {
      await this.createDatabase(tenantId, tenant.slug);
    }

    if (existing?.database?.schemaVersion !== targetVersion) {
      await this.migrate(tenantId, tenant.slug, targetVersion);
    }

    await store.activate(tenantId);
    this.log(`Tenant ${tenant.slug} ACTIVE en ${targetVersion}`);
    return {
      tenantId,
      outcome: existing ? 'RESUMED' : 'CREATED',
      schemaVersion: targetVersion,
    };
  }

  /** Mismo slug y mismo NIT: es el mismo cliente. Si solo coincide uno, es un conflicto. */
  private async findExisting(
    tenant: NewTenant,
  ): Promise<ExistingTenant | null> {
    const found = await this.deps.store.findBySlugOrNit(
      tenant.slug,
      tenant.nit,
    );
    if (!found.length) return null;
    const same = found.find(
      (t) => t.slug === tenant.slug && t.nit === tenant.nit,
    );
    if (!same) {
      const bySlug = found.some((t) => t.slug === tenant.slug);
      throw new ProvisioningError(
        'CONFLICT',
        bySlug
          ? `El slug ${tenant.slug} ya es de otro tenant`
          : 'El NIT ya es de otro tenant',
      );
    }
    if (same.status === 'CANCELLED') {
      throw new ProvisioningError(
        'CANCELLED',
        `El tenant ${tenant.slug} está cancelado; reactivarlo no es parte del alta`,
      );
    }
    return same;
  }

  private async checkCapacity(): Promise<void> {
    const { projectsLimit } = this.config;
    const count = await this.neonStep('contar proyectos', () =>
      this.deps.neon.countProjects(),
    );
    if (count >= projectsLimit) {
      throw new ProvisioningError(
        'PROJECTS_LIMIT',
        `Neon no tiene cupo: ${count} de ${projectsLimit} proyectos en la organización. ` +
          'No se creó nada. Amplía el plan (y NEON_PROJECTS_LIMIT) o libera proyectos.',
      );
    }
    if (count + 1 >= projectsLimit * LOW_CAPACITY_RATIO) {
      this.log(
        `Aviso: con este alta quedan ${projectsLimit - count - 1} proyectos libres en Neon (límite ${projectsLimit})`,
      );
    }
  }

  private async createDatabase(tenantId: string, slug: string): Promise<void> {
    const { neon, cipher, store } = this.deps;
    const { regionId, minComputeUnits, maxComputeUnits } = this.config;
    const name = neonProjectName(tenantId);
    let project = await this.neonStep('buscar el proyecto', () =>
      neon.findProjectByName(name),
    );
    if (project) {
      this.log(`Proyecto ${project.id} ya existía en Neon; se reutiliza`);
    } else {
      try {
        project = await neon.createProject({
          name,
          regionId,
          minComputeUnits,
          maxComputeUnits,
        });
      } catch (error) {
        if (error instanceof NeonApiError && error.isProjectsLimit) {
          // Otra alta tomó el último cupo entre el conteo y la creación.
          throw new ProvisioningError(
            'PROJECTS_LIMIT',
            `Neon rechazó el proyecto por límite del plan (${error.message}). ` +
              `El tenant ${slug} quedó en PROVISIONING sin base: amplía el plan o libera proyectos y vuelve a correr el alta.`,
          );
        }
        throw this.neonFailure('crear el proyecto', slug, error);
      }
      this.log(`Proyecto ${project.id} creado en ${regionId}`);
    }
    const projectId = project.id;
    await this.neonStep('esperar el cómputo', () =>
      neon.waitForOperations(projectId),
    );
    const [pooled, direct] = await this.neonStep('pedir las cadenas', () =>
      Promise.all([
        neon.connectionUri(projectId, true),
        neon.connectionUri(projectId, false),
      ]),
    );
    await store.attachDatabase(tenantId, {
      neonProjectId: projectId,
      neonBranchId: project.branchId,
      region: regionId,
      pooledUrlEncrypted: cipher.encrypt(pooled, { tenantId, kind: 'pooled' }),
      directUrlEncrypted: cipher.encrypt(direct, { tenantId, kind: 'direct' }),
      minComputeUnits,
      maxComputeUnits,
    });
    this.log('Cadenas de conexión cifradas y guardadas');
  }

  private async migrate(
    tenantId: string,
    slug: string,
    targetVersion: string,
  ): Promise<void> {
    const { resolver, runner, store } = this.deps;
    const url = await resolver.resolveDirectDatabaseUrl(tenantId);
    const { error } = await applyMigrations(
      runner,
      url,
      this.config.migrations,
      this.deps.migrationOptions,
    );
    if (error) {
      throw new ProvisioningError(
        'MIGRATION_FAILED',
        `Migración inicial: ${error}. El tenant ${slug} quedó en PROVISIONING; vuelve a correr el alta.`,
      );
    }
    await store.recordSchemaVersion(tenantId, targetVersion, this.now());
    this.log(`Migraciones aplicadas y verificadas (${targetVersion})`);
  }

  private async neonStep<T>(step: string, task: () => Promise<T>): Promise<T> {
    try {
      return await task();
    } catch (error) {
      throw this.neonFailure(step, null, error);
    }
  }

  private neonFailure(
    step: string,
    slug: string | null,
    error: unknown,
  ): ProvisioningError {
    const detail =
      error instanceof NeonApiError
        ? error.message
        : error instanceof Error
          ? `${error.name}: ${error.message}`
          : 'error desconocido';
    const state = slug ? ` El tenant ${slug} quedó en PROVISIONING.` : '';
    return new ProvisioningError(
      'NEON_FAILED',
      `Neon, al ${step}: ${detail}.${state}`,
    );
  }
}

// Los mensajes no llevan el NIT: en una persona natural es su cédula.
const SLUG = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^\+?\d{7,15}$/;
const BUSINESS_TYPES = new Set<string>(Object.values(BusinessType));

function normalize(input: NewTenant): NewTenant {
  return {
    slug: input.slug.trim().toLowerCase(),
    legalName: input.legalName.trim(),
    nit: input.nit.trim(),
    nitDv: input.nitDv.trim(),
    businessType: input.businessType,
    contactEmail: input.contactEmail.trim().toLowerCase(),
    contactPhone: input.contactPhone?.trim() || undefined,
  };
}

function validateTenant(t: NewTenant): void {
  const problems: string[] = [];
  if (!SLUG.test(t.slug)) {
    problems.push(
      'slug: de 3 a 40 caracteres, minúsculas, dígitos y guiones, sin guion al inicio ni al final',
    );
  }
  if (t.legalName.length < 2 || t.legalName.length > 200) {
    problems.push('razón social: entre 2 y 200 caracteres');
  }
  if (!/^\d{3,10}$/.test(t.nit)) {
    problems.push(
      'NIT: de 3 a 10 dígitos, sin puntos, guiones ni dígito de verificación',
    );
  } else if (!isValidNitCheckDigit(t.nit, t.nitDv)) {
    problems.push('dígito de verificación: no corresponde al NIT');
  }
  if (!BUSINESS_TYPES.has(t.businessType)) {
    problems.push(`tipo de negocio: uno de ${[...BUSINESS_TYPES].join(', ')}`);
  }
  if (!EMAIL.test(t.contactEmail) || t.contactEmail.length > 254) {
    problems.push('correo de contacto inválido');
  }
  if (t.contactPhone !== undefined && !PHONE.test(t.contactPhone)) {
    problems.push('teléfono: de 7 a 15 dígitos, con + opcional');
  }
  if (problems.length) {
    throw new ProvisioningError('INVALID_INPUT', problems.join('; '));
  }
}

function validateConfig(config: ProvisioningConfig): void {
  if (!config.migrations.length) {
    throw new ProvisioningError(
      'INVALID_INPUT',
      'No hay migraciones en el repositorio',
    );
  }
  if (!/^[a-z0-9-]+$/.test(config.regionId)) {
    throw new ProvisioningError(
      'INVALID_INPUT',
      `Región de Neon inválida: ${config.regionId}`,
    );
  }
  if (!Number.isInteger(config.projectsLimit) || config.projectsLimit < 1) {
    throw new ProvisioningError(
      'INVALID_INPUT',
      'NEON_PROJECTS_LIMIT debe ser un entero mayor que 0',
    );
  }
  const { minComputeUnits: min, maxComputeUnits: max } = config;
  if (!(min >= 0.25 && max >= min && max <= 16)) {
    throw new ProvisioningError(
      'INVALID_INPUT',
      'Cómputo inválido: 0,25 ≤ mínimo ≤ máximo ≤ 16 CU',
    );
  }
}
