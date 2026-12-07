/**
 * Resolver de producción: busca la base del tenant en el plano de control y
 * descifra su cadena de conexión (`docs/arquitectura.md` §5). Reemplaza a
 * `EnvSingleTenantResolver` cuando el tenant llegue del JWT de la caja.
 *
 * Qué estados dan acceso:
 *
 * | Estado         | Cadena `pooled` (app) | Cadena `direct` (migraciones) |
 * | -------------- | --------------------- | ----------------------------- |
 * | `PROVISIONING` | no: la base no está lista | sí: el alta la migra      |
 * | `ACTIVE`       | sí                    | sí                            |
 * | `SUSPENDED`    | sí: el bloqueo del sync lo aplica el módulo de sync, con aviso | sí |
 * | `CANCELLED`    | no                    | no                            |
 */
import type { TenantStatus } from '../generated/control-plane/client';
import type { ConnectionCipher, ConnectionKind } from './connection-cipher';
import { TenantConnectionResolver, withVerifiedSsl } from './tenant-connection';
import type { TenantDirectory } from './tenant-directory';

export type TenantResolutionErrorCode =
  | 'INVALID_TENANT_ID'
  | 'UNKNOWN_TENANT'
  | 'TENANT_NOT_READY'
  | 'TENANT_CANCELLED';

export class TenantResolutionError extends Error {
  override readonly name = 'TenantResolutionError';
  constructor(
    readonly code: TenantResolutionErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const ALLOWED: Readonly<Record<ConnectionKind, readonly TenantStatus[]>> = {
  pooled: ['ACTIVE', 'SUSPENDED'],
  direct: ['PROVISIONING', 'ACTIVE', 'SUSPENDED'],
};

// Los ids del plano de control son UUID (`@db.Uuid`).
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class ControlPlaneTenantResolver extends TenantConnectionResolver {
  constructor(
    private readonly directory: TenantDirectory,
    private readonly cipher: ConnectionCipher,
  ) {
    super();
  }

  /** Cadena con pooler, para el backend en ejecución. */
  resolveDatabaseUrl(tenantId: string): Promise<string> {
    return this.resolve(tenantId, 'pooled');
  }

  /** Cadena directa, sin pooler: solo para el job de migraciones y el alta. */
  resolveDirectDatabaseUrl(tenantId: string): Promise<string> {
    return this.resolve(tenantId, 'direct');
  }

  private async resolve(
    tenantId: string,
    kind: ConnectionKind,
  ): Promise<string> {
    if (typeof tenantId !== 'string' || !UUID_PATTERN.test(tenantId)) {
      // Un id que no es UUID ni llega a la base: Prisma fallaría con otro error.
      throw new TenantResolutionError(
        'INVALID_TENANT_ID',
        'El id del tenant no es un UUID',
      );
    }
    const record = await this.directory.findDatabase(tenantId);
    if (!record) {
      throw new TenantResolutionError(
        'UNKNOWN_TENANT',
        `El tenant ${tenantId} no existe o no tiene base`,
      );
    }
    if (!ALLOWED[kind].includes(record.status)) {
      throw new TenantResolutionError(
        record.status === 'CANCELLED' ? 'TENANT_CANCELLED' : 'TENANT_NOT_READY',
        `El tenant ${tenantId} está en estado ${record.status}: sin acceso ${kind}`,
      );
    }
    const encrypted =
      kind === 'pooled' ? record.pooledUrlEncrypted : record.directUrlEncrypted;
    return withVerifiedSsl(this.cipher.decrypt(encrypted, { tenantId, kind }));
  }
}
