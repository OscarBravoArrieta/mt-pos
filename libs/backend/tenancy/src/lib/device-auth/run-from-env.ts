/**
 * Emite un código de emparejamiento con las piezas reales: plano de control,
 * llaves de las cadenas y la base del tenant (para comprobar la terminal).
 *
 * Variables: `CONTROL_PLANE_DATABASE_URL`, `TENANT_SECRETS_KEYS`
 * y `TENANT_SECRETS_ACTIVE_KEY`.
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient as TenantPrismaClient } from '../../generated/tenant/client';
import { connectionCipherFromEnv } from '../connection-cipher';
import { createControlPlanePrisma } from '../control-plane-prisma';
import { ControlPlaneTenantResolver } from '../control-plane-tenant.resolver';
import { PrismaTenantDirectory } from '../tenant-directory';
import {
  issuePairingCode,
  type IssuedPairingCode,
  revokeDevice,
  type RevokeDeviceInput,
  type RevokedDevice,
  type TerminalRecord,
} from './device-auth.service';
import { PrismaDeviceRegistry } from './device-registry';

type Env = Readonly<Record<string, string | undefined>>;

export interface PairDeviceInput {
  /** Id o slug del tenant. */
  readonly tenant: string;
  readonly terminalId: string;
  readonly operatorEmail: string;
  readonly replace: boolean;
}

export async function issuePairingCodeFromEnv(
  env: Env,
  input: PairDeviceInput,
): Promise<IssuedPairingCode> {
  const controlPlane = createControlPlanePrisma(env);
  const resolver = new ControlPlaneTenantResolver(
    new PrismaTenantDirectory(controlPlane),
    connectionCipherFromEnv(env),
  );
  const opened: TenantPrismaClient[] = [];
  try {
    return await issuePairingCode(new PrismaDeviceRegistry(controlPlane), {
      ...input,
      findTerminal: async (
        tenantId,
        terminalId,
      ): Promise<TerminalRecord | null> => {
        const tenant = new TenantPrismaClient({
          adapter: new PrismaPg({
            connectionString: await resolver.resolveDatabaseUrl(tenantId),
          }),
        });
        opened.push(tenant);
        return tenant.terminal.findFirst({
          where: { id: terminalId, active: true, deletedAt: null },
          select: { id: true, name: true },
        });
      },
    });
  } finally {
    await Promise.all(opened.map((client) => client.$disconnect()));
    await controlPlane.$disconnect();
  }
}

/** Revoca una caja (`revoke-device`). Variable: `CONTROL_PLANE_DATABASE_URL`. */
export async function revokeDeviceFromEnv(
  env: Env,
  input: RevokeDeviceInput,
): Promise<RevokedDevice> {
  const controlPlane = createControlPlanePrisma(env);
  try {
    return await revokeDevice(new PrismaDeviceRegistry(controlPlane), input);
  } finally {
    await controlPlane.$disconnect();
  }
}
