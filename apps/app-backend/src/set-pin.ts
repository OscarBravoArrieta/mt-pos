/**
 * Pone o borra el PIN de caja de una persona (`docs/arquitectura.md` §5,
 * «Usuarios con PIN en la caja»). Para soporte y pruebas; en app-admin la
 * persona lo pone ella misma en «Mi PIN».
 *
 *   echo 482913 | npx nx run app-backend:set-pin -- --tenant tienda-sol \
 *     --email ana@tiendadelsol.co --operator soporte@marjo.co
 *   npx nx run app-backend:set-pin -- --tenant tienda-sol \
 *     --email ana@tiendadelsol.co --operator soporte@marjo.co --clear
 *
 * El PIN se lee de la entrada estándar, nunca de un argumento: así no queda
 * en el historial de la consola ni en la lista de procesos.
 *
 * - `--tenant`: slug o id del tenant (debe estar ACTIVE).
 * - `--email`: la persona (debe pertenecer al comercio).
 * - `--operator`: correo de soporte o del dueño del comercio.
 * - `--clear`: borra el PIN; la persona deja de entrar a la caja cuando la
 *   caja haga su próximo syncPull.
 *
 * Variables: CONTROL_PLANE_DATABASE_URL, TENANT_SECRETS_KEYS y
 * TENANT_SECRETS_ACTIVE_KEY (ver .env.example).
 *
 * Salida: 0 hecho; 1 si no se pudo (comercio, operador, persona, base);
 * 2 si los argumentos o el PIN son inválidos.
 */
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  describeError,
  SetPinError,
  setPinFromEnv,
} from '@mt-pos/backend-tenancy';

// En desarrollo, las variables salen del .env de la raíz (ignorado por git).
if (existsSync('.env')) process.loadEnvFile('.env');

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8').trim();
}

async function main(): Promise<number> {
  let values: {
    tenant?: string;
    email?: string;
    operator?: string;
    clear?: boolean;
  };
  try {
    ({ values } = parseArgs({
      options: {
        tenant: { type: 'string' },
        email: { type: 'string' },
        operator: { type: 'string' },
        clear: { type: 'boolean', default: false },
      },
      strict: true,
    }));
  } catch (error) {
    console.error((error as Error).message);
    return 2;
  }
  const missing = (['tenant', 'email', 'operator'] as const).filter(
    (name) => !values[name],
  );
  if (missing.length) {
    console.error(`Faltan: ${missing.map((m) => `--${m}`).join(', ')}`);
    return 2;
  }
  let pin: string | null = null;
  if (!values.clear) {
    if (process.stdin.isTTY) {
      console.error('Pase el PIN por la entrada estándar (echo 482913 | …)');
      return 2;
    }
    pin = await readStdin();
  }

  const result = await setPinFromEnv(process.env, {
    tenant: values.tenant as string,
    email: values.email as string,
    operatorEmail: values.operator as string,
    pin,
  });
  console.log(`Comercio: ${result.tenantSlug}`);
  console.log(`Usuario en el comercio: ${result.tenantUserId}`);
  console.log(
    result.cleared
      ? 'PIN borrado: deja de entrar a la caja tras su próximo syncPull.'
      : 'PIN guardado: llega a las cajas en su próximo syncPull.',
  );
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    if (error instanceof SetPinError) {
      console.error(`${error.code}: ${error.message}`);
      process.exitCode = [
        'PIN_FORMAT',
        'PIN_TRIVIAL',
        'INVALID_INPUT',
      ].includes(error.code)
        ? 2
        : 1;
      return;
    }
    // Plano de control, llaves u otro: sin URLs ni hosts.
    console.error(describeError(error));
    process.exitCode = 1;
  },
);
