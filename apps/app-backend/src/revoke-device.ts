/**
 * Revoca una caja (`docs/arquitectura.md` §5): deja de recibir token y el sync
 * la rechaza en menos de 30 s, sin esperar a que venza el token que tiene. La
 * caja sigue vendiendo sin red y conserva su outbox.
 *
 *   npx nx run app-backend:revoke-device -- --tenant tienda-sol \
 *     --terminal 0193a5c2-... --operator soporte@marjo.co --reason "Caja robada"
 *
 * - `--tenant`: slug o id del tenant (en cualquier estado).
 * - `--terminal`: `Terminal.id` de la caja (su `deviceId`).
 * - `--operator`: correo de soporte o del dueño del comercio.
 * - `--reason`: opcional; queda en `DeviceRegistration.revokeReason`.
 *
 * Es idempotente. También anula los códigos de emparejamiento que la terminal
 * no ha canjeado. Para rehabilitarla se empareja de nuevo con `pair-device`:
 * el código solo lo canjea una caja con la base local de esa terminal; una
 * caja sin ella se enrola como terminal nueva.
 *
 * Variable: CONTROL_PLANE_DATABASE_URL (ver .env.example).
 *
 * Salida: 0 hecho; 1 si no se pudo (tenant, operador, caja, base); 2 si los
 * argumentos son inválidos.
 */
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  describeError,
  PairingError,
  revokeDeviceFromEnv,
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
  const missing = (['tenant', 'terminal', 'operator'] as const).filter(
    (name) => !values[name],
  );
  if (missing.length) {
    console.error(`Faltan: ${missing.map((m) => `--${m}`).join(', ')}`);
    return 2;
  }

  const revoked = await revokeDeviceFromEnv(process.env, {
    tenant: values.tenant as string,
    terminalId: values.terminal as string,
    operatorEmail: values.operator as string,
    reason: values.reason,
  });
  console.log(
    revoked.result === 'REVOKED'
      ? 'Caja revocada. Deja de sincronizar en menos de 30 s.'
      : 'La caja ya estaba revocada; no cambió nada.',
  );
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    if (error instanceof PairingError) {
      console.error(`${error.code}: ${error.message}`);
      process.exitCode = error.code === 'INVALID_INPUT' ? 2 : 1;
      return;
    }
    // Plano de control u otro: sin URLs ni hosts.
    console.error(describeError(error));
    process.exitCode = 1;
  },
);
