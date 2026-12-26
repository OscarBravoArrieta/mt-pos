/**
 * Desbloquea una caja marcada como base vieja (docs/specs/protocolo-sync.md,
 * «Base restaurada»). Solo soporte interno, ante un falso positivo.
 *
 *   npx nx run app-backend:clear-stale-base -- --tenant tienda-sol \
 *     --terminal 0193a5c2-... --operator soporte@marjo.co \
 *     --reason "Falso positivo: carrera del servidor, revisados los conflictos"
 *
 * - `--tenant`: slug o id del tenant.
 * - `--terminal`: `Terminal.id` de la caja (su `deviceId`).
 * - `--operator`: correo de un PlatformUser de soporte (`isStaff`).
 * - `--reason`: obligatorio; queda en `DeviceRegistration.staleClearReason`.
 *
 * ANTES de usarlo: revise los `SyncConflict` de la terminal y confirme que no
 * hay otra caja activa con la misma terminal (equipo original retirado o
 * copia destruida). Si dos cajas venden con la misma terminal, repiten
 * consecutivos DIAN.
 *
 * La caja borra su marca en su próximo sync (hasta ~30 s más por el caché del
 * servidor), si la marca es anterior al desbloqueo y su base ya no va atrás.
 * Si va atrás, se vuelve a marcar: es una copia vieja y se enrola como
 * terminal nueva.
 *
 * Variable: CONTROL_PLANE_DATABASE_URL (ver .env.example).
 *
 * Salida: 0 hecho; 1 si no se pudo (tenant, operador, caja, base); 2 si los
 * argumentos son inválidos.
 */
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  ClearStaleBaseError,
  clearStaleBaseFromEnv,
  describeError,
} from '@mt-pos/backend-tenancy';

// En desarrollo, las variables salen del .env de la raíz (ignorado por git).
if (existsSync('.env')) process.loadEnvFile('.env');

async function main(): Promise<number> {
  let values: {
    tenant?: string;
    terminal?: string;
    operator?: string;
    reason?: string;
  };
  try {
    ({ values } = parseArgs({
      options: {
        tenant: { type: 'string' },
        terminal: { type: 'string' },
        operator: { type: 'string' },
        reason: { type: 'string' },
      },
      strict: true,
    }));
  } catch (error) {
    console.error((error as Error).message);
    return 2;
  }
  const missing = (['tenant', 'terminal', 'operator', 'reason'] as const).filter(
    (name) => !values[name],
  );
  if (missing.length) {
    console.error(`Faltan: ${missing.map((m) => `--${m}`).join(', ')}`);
    return 2;
  }

  const report = await clearStaleBaseFromEnv(process.env, {
    tenant: values.tenant as string,
    terminalId: values.terminal as string,
    operatorEmail: values.operator as string,
    reason: values.reason as string,
  });
  console.log(
    `Caja ${report.terminalId} de ${report.slug} desbloqueada (${report.clearedAt.toISOString()}). ` +
      'Vuelve a vender en su próximo sync si su base no va atrás.',
  );
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    if (error instanceof ClearStaleBaseError) {
      console.error(`${error.code}: ${error.message}`);
      process.exitCode = error.code === 'INVALID_INPUT' ? 2 : 1;
      return;
    }
    // Plano de control u otro: sin URLs ni hosts.
    console.error(describeError(error));
    process.exitCode = 1;
  },
);
