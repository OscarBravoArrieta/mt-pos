/**
 * Suspende o reactiva un comercio (`docs/arquitectura.md` §5). Solo soporte
 * interno: suspender es una decisión de cobro.
 *
 *   npx nx run app-backend:set-tenant-status -- --tenant tienda-sol \
 *     --status SUSPENDED --operator soporte@marjo.co \
 *     --reason "Factura de noviembre sin pagar"
 *
 * - `--tenant`: slug o id del tenant.
 * - `--status`: `SUSPENDED` o `ACTIVE`. Solo se pasa entre esos dos.
 * - `--operator`: correo de un PlatformUser de soporte (`isStaff`).
 * - `--reason`: obligatorio; queda en `TenantStatusChange`.
 *
 * Suspendido: las cajas siguen vendiendo sin red, sus eventos esperan en el
 * outbox y muestran un aviso; las personas entran a app-admin con aviso. Al
 * reactivar, las cajas sincronizan solas en menos de 5 minutos.
 *
 * Variable: CONTROL_PLANE_DATABASE_URL (ver .env.example).
 *
 * Salida: 0 hecho (o ya estaba así); 1 si no se pudo (tenant, operador,
 * estado actual, base); 2 si los argumentos son inválidos.
 */
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  describeError,
  setTenantStatusFromEnv,
  TenantStatusError,
} from '@mt-pos/backend-tenancy';

// En desarrollo, las variables salen del .env de la raíz (ignorado por git).
if (existsSync('.env')) process.loadEnvFile('.env');

async function main(): Promise<number> {
  let values: {
    tenant?: string;
    status?: string;
    operator?: string;
    reason?: string;
  };
  try {
    ({ values } = parseArgs({
      options: {
        tenant: { type: 'string' },
        status: { type: 'string' },
        operator: { type: 'string' },
        reason: { type: 'string' },
      },
      strict: true,
    }));
  } catch (error) {
    console.error((error as Error).message);
    return 2;
  }
  const missing = (['tenant', 'status', 'operator', 'reason'] as const).filter(
    (name) => !values[name],
  );
  if (missing.length) {
    console.error(`Faltan: ${missing.map((m) => `--${m}`).join(', ')}`);
    return 2;
  }

  const report = await setTenantStatusFromEnv(process.env, {
    tenant: values.tenant as string,
    status: values.status as string,
    operatorEmail: values.operator as string,
    reason: values.reason as string,
  });
  console.log(
    report.outcome === 'CHANGED'
      ? `${report.slug}: ${report.from} → ${report.to}`
      : `${report.slug} ya estaba en ${report.to}; no cambió nada.`,
  );
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    if (error instanceof TenantStatusError) {
      console.error(`${error.code}: ${error.message}`);
      process.exitCode = error.code === 'INVALID_INPUT' ? 2 : 1;
      return;
    }
    // Plano de control u otro: sin URLs ni hosts.
    console.error(describeError(error));
    process.exitCode = 1;
  },
);
