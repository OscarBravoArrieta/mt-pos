/**
 * Invita a una persona a app-admin (`docs/arquitectura.md` §5, «Login de
 * app-admin»): crea su usuario en el comercio con el rol `admin` y, si aún no
 * tiene contraseña, imprime un enlace de activación de un solo uso, válido
 * 24 horas.
 *
 *   npx nx run app-backend:invite-user -- --tenant tienda-sol \
 *     --email ana@tiendadelsol.co --name "Ana Pérez" \
 *     --operator soporte@marjo.co [--role admin|supervisor|cajero] [--owner]
 *
 * - `--tenant`: slug o id del tenant (debe estar ACTIVE).
 * - `--email`, `--name`: la persona invitada.
 * - `--operator`: correo del PlatformUser que invita (soporte o dueño).
 * - `--role`: rol de sistema (`admin` por defecto). Los roles se suman: invitar
 *   de nuevo con otro rol no quita el anterior.
 * - `--owner`: la persona queda como dueña del comercio (puede emparejar
 *   cajas e invitar a otros).
 *
 * Es idempotente: repetirlo con el mismo correo no duplica nada y emite un
 * enlace nuevo si la persona aún no ha activado su cuenta. El enlace se envía
 * a la persona por un canal privado; no se guarda en claro en ningún lado.
 *
 * Variables: CONTROL_PLANE_DATABASE_URL, TENANT_SECRETS_KEYS,
 * TENANT_SECRETS_ACTIVE_KEY y ADMIN_BASE_URL (ver .env.example).
 *
 * Salida: 0 con la invitación hecha; 1 si no se pudo (tenant, operador,
 * base); 2 si los argumentos son inválidos.
 */
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
  describeError,
  InviteError,
  inviteUserFromEnv,
} from '@mt-pos/backend-tenancy';
import type { SystemRoleName } from '@mt-pos/shared-authz';

// En desarrollo, las variables salen del .env de la raíz (ignorado por git).
if (existsSync('.env')) process.loadEnvFile('.env');

async function main(): Promise<number> {
  let values: {
    tenant?: string;
    email?: string;
    name?: string;
    operator?: string;
    owner?: boolean;
    role?: string;
  };
  try {
    ({ values } = parseArgs({
      options: {
        tenant: { type: 'string' },
        email: { type: 'string' },
        name: { type: 'string' },
        operator: { type: 'string' },
        owner: { type: 'boolean', default: false },
        role: { type: 'string', default: 'admin' },
      },
      strict: true,
    }));
  } catch (error) {
    console.error((error as Error).message);
    return 2;
  }
  const missing = (['tenant', 'email', 'name', 'operator'] as const).filter(
    (name) => !values[name],
  );
  if (missing.length) {
    console.error(`Faltan: ${missing.map((m) => `--${m}`).join(', ')}`);
    return 2;
  }

  const report = await inviteUserFromEnv(process.env, {
    tenant: values.tenant as string,
    email: values.email as string,
    name: values.name as string,
    operatorEmail: values.operator as string,
    owner: values.owner === true,
    // Lo valida inviteUser (INVALID_INPUT si no es un rol de sistema).
    role: values.role as SystemRoleName,
  });
  console.log(`Comercio: ${report.tenantSlug}`);
  console.log(`Persona: ${report.platformUserId}`);
  console.log(
    `Usuario en el comercio: ${report.tenantUserId} (rol ${values.role})`,
  );
  if (report.activationLink && report.activationExpiresAt) {
    console.log(`Enlace de activación: ${report.activationLink}`);
    console.log(
      `Vence: ${report.activationExpiresAt.toISOString()} (un solo uso; si vence, invite de nuevo)`,
    );
  } else {
    console.log('Ya tenía contraseña: ingresa con ella; no hace falta enlace.');
  }
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    if (error instanceof InviteError) {
      console.error(`${error.code}: ${error.message}`);
      process.exitCode = error.code === 'INVALID_INPUT' ? 2 : 1;
      return;
    }
    // Plano de control, llaves u otro: sin URLs ni hosts.
    console.error(describeError(error));
    process.exitCode = 1;
  },
);
