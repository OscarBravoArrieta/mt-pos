/**
 * Comando del job de migraciones por oleadas (`docs/arquitectura.md` §5).
 * Corre en cualquier máquina; en producción, en la región de Neon.
 *
 *   npx nx run app-backend:migrate-tenants -- [opciones]
 *   node dist/apps/app-backend/migrate-tenants.js [opciones]   (desde la raíz)
 *
 * Opciones:
 *   --dry-run              solo muestra el plan; no crea la corrida ni toca bases
 *   --force                incluye los tenants que ya están en la versión objetivo
 *   --description "texto"  queda en MigrationRun.description
 *   --started-by quien     queda en MigrationRun.startedBy (por defecto, el usuario del sistema)
 *   --concurrency N        tenants en paralelo (por defecto, la mitad de los núcleos)
 *
 * Variables: CONTROL_PLANE_DATABASE_URL, TENANT_SECRETS_KEYS,
 * TENANT_SECRETS_ACTIVE_KEY (ver .env.example).
 *
 * Salida: 0 si todo quedó migrado y verificado; 1 si algún tenant falló o el
 * job se detuvo; 2 si los argumentos o la configuración son inválidos.
 */
import { existsSync } from 'node:fs';
import { userInfo } from 'node:os';
import { parseArgs } from 'node:util';
import {
  describeError,
  runTenantMigrationsFromEnv,
} from '@mt-pos/backend-tenancy';

// En desarrollo, las variables salen del .env de la raíz (ignorado por git).
if (existsSync('.env')) process.loadEnvFile('.env');

async function main(): Promise<number> {
  let values: {
    'dry-run'?: boolean;
    force?: boolean;
    description?: string;
    'started-by'?: string;
    concurrency?: string;
  };
  try {
    ({ values } = parseArgs({
      options: {
        'dry-run': { type: 'boolean' },
        force: { type: 'boolean' },
        description: { type: 'string' },
        'started-by': { type: 'string' },
        concurrency: { type: 'string' },
      },
      strict: true,
    }));
  } catch (error) {
    console.error((error as Error).message);
    return 2;
  }
  const concurrency =
    values.concurrency === undefined ? undefined : Number(values.concurrency);
  if (
    concurrency !== undefined &&
    (!Number.isInteger(concurrency) || concurrency < 1)
  ) {
    console.error('--concurrency debe ser un entero mayor que 0');
    return 2;
  }

  const report = await runTenantMigrationsFromEnv(process.env, {
    root: process.cwd(),
    dryRun: values['dry-run'],
    force: values.force,
    description: values.description,
    startedBy: values['started-by'] ?? userInfo().username,
    concurrency,
    log: (line) => console.log(line),
  });

  if (report.runId === null) {
    for (const t of report.plan) {
      console.log(`  ola ${t.wave} ${t.tenantId} ${t.state}`);
    }
    console.log('Simulación: no se migró nada');
    return 0;
  }
  console.log(
    `Corrida ${report.runId}: ${report.succeeded.length} migrados, ` +
      `${report.failed.length} con fallas, ${report.skipped} sin migrar` +
      (report.aborted ? ' (se detuvo tras el canario)' : ''),
  );
  // Datos por revisar: no son fallas (el código de salida no cambia), pero
  // alguien debe verlos. Quedan en MigrationRunTenant.reviewFindings.
  if (report.needsReview.length) {
    console.log(
      `${report.needsReview.length} tenants con datos por revisar (MigrationRunTenant.reviewFindings):`,
    );
    for (const { tenantId, findings } of report.needsReview) {
      console.log(`  ${tenantId}: ${findings.length} hallazgos`);
    }
  }
  return report.failed.length || report.aborted ? 1 : 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    // Errores de configuración o del plano de control: sin URLs ni hosts.
    console.error(describeError(error));
    process.exitCode = 2;
  },
);
