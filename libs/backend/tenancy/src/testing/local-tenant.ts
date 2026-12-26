/**
 * Solo para pruebas y simulaciones (tools/offline-poc): registra en el plano
 * de control un tenant ACTIVE cuya base ya existe (p. ej. la de
 * `TENANT_DATABASE_URL`), y un operador de soporte para emparejar cajas. No
 * crea proyectos de Neon ni migra: para eso está `provision-tenant`.
 *
 * Idempotente por slug y por correo. No se exporta en el índice de la
 * librería: se importa por ruta desde las herramientas.
 */
import { connectionCipherFromEnv } from '../lib/connection-cipher';
import { createControlPlanePrisma } from '../lib/control-plane-prisma';

type Env = Readonly<Record<string, string | undefined>>;

export interface LocalTenant {
  readonly tenantId: string;
  readonly operatorEmail: string;
}

export async function registerLocalTenant(
  env: Env,
  options: {
    readonly slug: string;
    /** Cadena de la base ya creada; se guarda cifrada, como en el alta real. */
    readonly databaseUrl: string;
    readonly operatorEmail: string;
  },
): Promise<LocalTenant> {
  const controlPlane = createControlPlanePrisma(env);
  const cipher = connectionCipherFromEnv(env);
  try {
    const tenant = await controlPlane.tenant.upsert({
      where: { slug: options.slug },
      create: {
        slug: options.slug,
        legalName: `Simulación ${options.slug}`,
        // NIT ficticio, único por slug (no pasa por la DIAN).
        nit: `SIM-${options.slug}`,
        nitDv: '0',
        businessType: 'MINIMARKET',
        status: 'ACTIVE',
        contactEmail: options.operatorEmail,
      },
      update: { status: 'ACTIVE' },
    });
    const encrypt = (kind: 'pooled' | 'direct') =>
      cipher.encrypt(options.databaseUrl, { tenantId: tenant.id, kind });
    const urls = {
      pooledUrlEncrypted: encrypt('pooled'),
      directUrlEncrypted: encrypt('direct'),
    };
    await controlPlane.tenantDatabase.upsert({
      where: { tenantId: tenant.id },
      create: {
        tenantId: tenant.id,
        neonProjectId: `local-${options.slug}`,
        region: 'local',
        ...urls,
      },
      update: urls,
    });
    await controlPlane.platformUser.upsert({
      where: { email: options.operatorEmail },
      create: {
        email: options.operatorEmail,
        // Sin contraseña utilizable: solo opera desde los comandos.
        passwordHash: '!',
        name: 'Soporte (simulación)',
        isStaff: true,
      },
      update: { isStaff: true },
    });
    return { tenantId: tenant.id, operatorEmail: options.operatorEmail };
  } finally {
    await controlPlane.$disconnect();
  }
}
