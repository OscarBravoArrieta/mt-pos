import { Injectable } from '@nestjs/common';
import { TenantConnectionResolver, withVerifiedSsl } from './tenant-connection';

/** Tenant único de la prueba de concepto offline. */
export const POC_TENANT_ID = 'poc';

/**
 * Resolver de un solo cliente para la prueba de concepto offline: la URL sale
 * de la variable `TENANT_DATABASE_URL` (ver .env.example). Lo reemplaza el
 * resolver del plano de control en la prueba de Neon (docs/arquitectura.md §5).
 */
@Injectable()
export class EnvSingleTenantResolver extends TenantConnectionResolver {
  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {
    super();
  }

  async resolveDatabaseUrl(tenantId: string): Promise<string> {
    if (tenantId !== POC_TENANT_ID) {
      throw new Error(`Tenant desconocido: ${tenantId}`);
    }
    const url = this.env['TENANT_DATABASE_URL'];
    if (!url) {
      throw new Error('Falta TENANT_DATABASE_URL (ver .env.example)');
    }
    return withVerifiedSsl(url);
  }
}
