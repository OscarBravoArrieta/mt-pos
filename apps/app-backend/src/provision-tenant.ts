/**
 * Comando de alta de un tenant (`docs/arquitectura.md` §5): registra el
 * cliente en el plano de control, crea su proyecto de Neon, guarda las
 * cadenas cifradas, aplica la migración inicial y lo deja ACTIVE.
 *
 *   npx nx run app-backend:provision-tenant -- --slug tienda-sol --legal-name "Tienda El Sol SAS" \
 *     --nit 900123456 --nit-dv 7 --business-type MINIMARKET --email admin@tiendasol.co [--phone 3001234567]
 *
 * Si falla a mitad de camino, el tenant queda en PROVISIONING: volver a correr
 * el mismo comando, con los mismos datos, sigue desde el paso pendiente.
 *
 * Variables: CONTROL_PLANE_DATABASE_URL, TENANT_SECRETS_KEYS,
 * TENANT_SECRETS_ACTIVE_KEY, NEON_API_KEY, NEON_REGION_ID y, opcionales,
 * NEON_PROJECTS_LIMIT, NEON_MIN_CU, NEON_MAX_CU (ver .env.example).
 *
 * Salida: 0 si el tenant quedó ACTIVE (o ya existía); 1 si el alta falló
 * (sin cupo en Neon, conflicto, Neon o migración); 2 si los argumentos o la
 * configuración son inválidos.
 */
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  type BusinessType,
  describeError,
  ProvisioningError,
  provisionTenantFromEnv,
} from '@mt-pos/backend-tenancy';

// En desarrollo, las variables salen del .env de la raíz (ignorado por git).
if (existsSync('.env')) process.loadEnvFile('.env');

const REQUIRED = [
  'slug',
  'legal-name',
  'nit',
  'nit-dv',
  'business-type',
  'email',
] as const;

async function main(): Promise<number> {
  let values: Partial<Record<(typeof REQUIRED)[number] | 'phone', string>>;
  try {
    ({ values } = parseArgs({
      options: {
        slug: { type: 'string' },
        'legal-name': { type: 'string' },
        nit: { type: 'string' },
        'nit-dv': { type: 'string' },
        'business-type': { type: 'string' },
        email: { type: 'string' },
        phone: { type: 'string' },
      },
      strict: true,
    }));
  } catch (error) {
    console.error((error as Error).message);
    return 2;
  }
  const missing = REQUIRED.filter((name) => !values[name]);
  if (missing.length) {
    console.error(`Faltan: ${missing.map((m) => `--${m}`).join(', ')}`);
    return 2;
  }

  const report = await provisionTenantFromEnv(
    process.env,
    {
      slug: values.slug as string,
      legalName: values['legal-name'] as string,
      nit: values.nit as string,
      nitDv: values['nit-dv'] as string,
      // La validación del valor la hace el job.
      businessType: (
        values['business-type'] as string
      ).toUpperCase() as BusinessType,
      contactEmail: values.email as string,
      contactPhone: values.phone,
    },
    { root: process.cwd(), log: (line) => console.log(line) },
  );
  const outcome = {
    CREATED: 'creado',
    RESUMED: 'completado (se retomó un alta a medias)',
    ALREADY_EXISTS: 'ya existía; no se cambió nada',
  }[report.outcome];
  console.log(`Tenant ${report.tenantId}: ${outcome}`);
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    if (error instanceof ProvisioningError) {
      console.error(`${error.code}: ${error.message}`);
      process.exitCode = error.code === 'INVALID_INPUT' ? 2 : 1;
      return;
    }
    // Plano de control, llaves u otro: sin URLs ni hosts.
    console.error(describeError(error));
    process.exitCode = 1;
  },
);
