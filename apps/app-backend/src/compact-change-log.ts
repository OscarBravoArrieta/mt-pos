/**
 * Compacta la bitácora de syncPull (`docs/specs/protocolo-sync.md`,
 * «Compactación»): de cada `(entity, entityId, branchId)` deja solo la fila
 * más nueva de `ChangeLog`, entre las de más de 30 días. Ninguna caja
 * necesita recargar.
 *
 *   npx nx run app-backend:compact-change-log -- --tenant tienda-sol
 *   npx nx run app-backend:compact-change-log -- --all \
 *     [--older-than-days 30] [--batch-size 10000]
 *
 * - `--tenant`: slug o id del tenant (ACTIVE o SUSPENDED).
 * - `--all`: todos los tenants ACTIVE o SUSPENDED con base, uno tras otro.
 *   El fallo de uno no detiene a los demás.
 * - `--older-than-days`: solo borra filas de más de esos días (por defecto
 *   30). Menos acerca el riesgo de referencias colgantes entre páginas a
 *   cajas que solo llevan unos días sin red.
 * - `--batch-size`: filas que revisa cada lote (por defecto 10.000).
 *
 * Un tenant sin la migración del índice se salta como fallido
 * (`INDEX_MISSING`): sin él, la compactación sería lentísima.
 *
 * Se puede correr en horario de venta: las ventas no pasan por la bitácora y
 * app-admin sigue escribiendo. Solo imprime slugs y conteos; nunca la
 * conexión.
 *
 * Variables: CONTROL_PLANE_DATABASE_URL, TENANT_SECRETS_KEYS y
 * TENANT_SECRETS_ACTIVE_KEY (ver .env.example).
 *
 * Salida: 0 si todo se compactó; 1 si algún tenant falló; 2 si los
 * argumentos son inválidos.
 */
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  describeError,
  forEachTenantDatabaseFromEnv,
  TenantDatabaseError,
  withTenantDatabaseFromEnv,
  type TenantPrismaClient,
} from '@mt-pos/backend-tenancy';
import {
  ChangeLogCompactionError,
  compactChangeLog,
  type ChangeLogCompactionReport,
} from '@mt-pos/backend-feature-sync';

// En desarrollo, las variables salen del .env de la raíz (ignorado por git).
if (existsSync('.env')) process.loadEnvFile('.env');

function describe(error: unknown): string {
  return error instanceof TenantDatabaseError ||
    error instanceof ChangeLogCompactionError
    ? `${error.code}: ${error.message}`
    : // Plano de control, base u otro: sin URLs ni hosts.
      describeError(error);
}

async function main(): Promise<number> {
  let values: {
    tenant?: string;
    all?: boolean;
    'batch-size'?: string;
    'older-than-days'?: string;
  };
  try {
    ({ values } = parseArgs({
      options: {
        tenant: { type: 'string' },
        all: { type: 'boolean', default: false },
        'batch-size': { type: 'string' },
        'older-than-days': { type: 'string' },
      },
      strict: true,
    }));
  } catch (error) {
    console.error((error as Error).message);
    return 2;
  }
  if (Boolean(values.tenant) === Boolean(values.all)) {
    console.error('Indica --tenant <slug> o --all (solo uno)');
    return 2;
  }
  const batchSize =
    values['batch-size'] === undefined
      ? undefined
      : Number(values['batch-size']);
  if (
    batchSize !== undefined &&
    (!Number.isInteger(batchSize) || batchSize < 1)
  ) {
    console.error('--batch-size debe ser un entero mayor que 0');
    return 2;
  }

  const olderThanDays =
    values['older-than-days'] === undefined
      ? undefined
      : Number(values['older-than-days']);
  if (
    olderThanDays !== undefined &&
    (!Number.isInteger(olderThanDays) || olderThanDays < 1)
  ) {
    console.error('--older-than-days debe ser un entero mayor que 0');
    return 2;
  }

  const compact = async (
    db: TenantPrismaClient,
    slug: string,
  ): Promise<ChangeLogCompactionReport> => {
    const report = await compactChangeLog(db, {
      batchSize,
      olderThanDays,
    });
    console.log(
      `${slug}: ${report.deleted} filas borradas en ${report.batches} lotes, hasta la versión ${report.upToVersion}.`,
    );
    return report;
  };

  if (values.tenant) {
    await withTenantDatabaseFromEnv(process.env, values.tenant, compact);
    return 0;
  }
  const results = await forEachTenantDatabaseFromEnv(process.env, compact);
  const failed = results.filter((r) => !r.ok);
  for (const r of failed) {
    if (!r.ok) console.error(`${r.tenantSlug}: ${describe(r.error)}`);
  }
  console.log(
    `${results.length - failed.length} de ${results.length} comercios compactados.`,
  );
  return failed.length > 0 ? 1 : 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(describe(error));
    process.exitCode = 1;
  },
);
