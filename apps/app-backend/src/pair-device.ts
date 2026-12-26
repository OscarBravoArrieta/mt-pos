/**
 * Emite un código de emparejamiento para una caja (`docs/arquitectura.md` §5):
 * de un solo uso, válido 10 minutos, para una terminal activa del tenant.
 *
 *   npx nx run app-backend:pair-device -- --tenant tienda-sol \
 *     --terminal 0193a5c2-... --operator soporte@marjo.co [--replace]
 *
 * - `--tenant`: slug o id del tenant (debe estar ACTIVE).
 * - `--terminal`: `Terminal.id` de la base del tenant; será el `deviceId`.
 * - `--operator`: correo del PlatformUser que empareja (soporte o dueño).
 * - `--replace`: la caja perdió solo su credencial y conserva su base local;
 *   la credencial anterior deja de servir cuando la caja canjee el código.
 *   Una caja que perdió su base se enrola como terminal nueva, nunca con
 *   `--replace` (reiniciaría `local_seq` y los consecutivos DIAN).
 *
 * La caja escribe el código en su pantalla de emparejamiento. El código no se
 * guarda en claro en ningún lado; si se pierde, se emite otro.
 *
 * Variables: CONTROL_PLANE_DATABASE_URL, TENANT_SECRETS_KEYS y
 * TENANT_SECRETS_ACTIVE_KEY (ver .env.example).
 *
 * Salida: 0 con el código emitido; 1 si no se pudo (tenant, operador,
 * terminal, base); 2 si los argumentos son inválidos.
 */
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  describeError,
  issuePairingCodeFromEnv,
  PairingError,
} from '@mt-pos/backend-tenancy';

// En desarrollo, las variables salen del .env de la raíz (ignorado por git).
if (existsSync('.env')) process.loadEnvFile('.env');

async function main(): Promise<number> {
  let values: {
    tenant?: string;
    terminal?: string;
    operator?: string;
    replace?: boolean;
  };
  try {
    ({ values } = parseArgs({
      options: {
        tenant: { type: 'string' },
        terminal: { type: 'string' },
        operator: { type: 'string' },
        replace: { type: 'boolean', default: false },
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

  const issued = await issuePairingCodeFromEnv(process.env, {
    tenant: values.tenant as string,
    terminalId: values.terminal as string,
    operatorEmail: values.operator as string,
    replace: values.replace === true,
  });
  console.log(`Terminal: ${issued.terminalName}`);
  console.log(`Código de emparejamiento: ${issued.code}`);
  console.log(
    `Vence: ${issued.expiresAt.toISOString()} (un solo uso; si vence, emita otro)`,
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
    // Plano de control, llaves u otro: sin URLs ni hosts.
    console.error(describeError(error));
    process.exitCode = 1;
  },
);
