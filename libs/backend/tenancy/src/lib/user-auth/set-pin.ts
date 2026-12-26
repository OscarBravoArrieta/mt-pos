/**
 * Pone o borra el PIN de caja de una persona (docs/arquitectura.md §5,
 * «Usuarios con PIN en la caja», decidido el 14 dic 2026). Lo usa el comando
 * `set-pin` (soporte y pruebas); en app-admin la persona lo pone ella misma
 * con `setMyPin`.
 *
 * Mismo control que `invite-user`: el operador es soporte (`isStaff`) o el
 * dueño activo del comercio, y el comercio está ACTIVE.
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { hashPin, pinProblem } from '@mt-pos/shared-authz';
import { PrismaClient as TenantPrismaClient } from '../../generated/tenant/client';
import { connectionCipherFromEnv } from '../connection-cipher';
import { createControlPlanePrisma } from '../control-plane-prisma';
import { ControlPlaneTenantResolver } from '../control-plane-tenant.resolver';
import { PrismaDeviceRegistry } from '../device-auth/device-registry';
import { PrismaTenantDirectory } from '../tenant-directory';
import { normalizeEmail } from './user-registry';

type Env = Readonly<Record<string, string | undefined>>;

export type SetPinErrorCode =
  | 'INVALID_INPUT'
  | 'PIN_FORMAT'
  | 'PIN_TRIVIAL'
  | 'TENANT_NOT_FOUND'
  | 'TENANT_NOT_ACTIVE'
  | 'OPERATOR_NOT_ALLOWED'
  | 'USER_NOT_FOUND';

export class SetPinError extends Error {
  override readonly name = 'SetPinError';
  constructor(
    readonly code: SetPinErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface SetPinInput {
  /** Slug o id del tenant. */
  readonly tenant: string;
  /** Correo de la persona (PlatformUser). */
  readonly email: string;
  readonly operatorEmail: string;
  /** PIN nuevo; `null` lo borra (la persona ya no entra a la caja). */
  readonly pin: string | null;
}

export interface SetPinResult {
  readonly tenantSlug: string;
  readonly tenantUserId: string;
  readonly cleared: boolean;
}

export async function setPinFromEnv(
  env: Env,
  input: SetPinInput,
): Promise<SetPinResult> {
  if (input.pin !== null) {
    const problem = pinProblem(input.pin);
    if (problem === 'FORMAT') {
      throw new SetPinError('PIN_FORMAT', 'El PIN debe tener 6 dígitos');
    }
    if (problem === 'TRIVIAL') {
      throw new SetPinError(
        'PIN_TRIVIAL',
        'El PIN es demasiado fácil (repetido o en escalera)',
      );
    }
  }
  const controlPlane = createControlPlanePrisma(env);
  try {
    const devices = new PrismaDeviceRegistry(controlPlane);
    const tenant = await devices.findTenant(input.tenant.trim());
    if (!tenant) {
      throw new SetPinError('TENANT_NOT_FOUND', 'Comercio desconocido');
    }
    if (tenant.status !== 'ACTIVE') {
      throw new SetPinError('TENANT_NOT_ACTIVE', 'El comercio no está activo');
    }
    const operator = await devices.findOperator(input.operatorEmail, tenant.id);
    if (!operator) {
      throw new SetPinError(
        'OPERATOR_NOT_ALLOWED',
        'El operador no es soporte ni dueño del comercio',
      );
    }
    const person = await controlPlane.platformUser.findUnique({
      where: { email: normalizeEmail(input.email) },
      select: {
        memberships: {
          where: { tenantId: tenant.id, active: true },
          select: { tenantUserId: true },
        },
      },
    });
    const tenantUserId = person?.memberships[0]?.tenantUserId;
    if (!tenantUserId) {
      throw new SetPinError(
        'USER_NOT_FOUND',
        'La persona no pertenece a este comercio',
      );
    }

    const resolver = new ControlPlaneTenantResolver(
      new PrismaTenantDirectory(controlPlane),
      connectionCipherFromEnv(env),
    );
    const db = new TenantPrismaClient({
      adapter: new PrismaPg({
        connectionString: await resolver.resolveDatabaseUrl(tenant.id),
      }),
    });
    try {
      const pinHash = input.pin === null ? null : await hashPin(input.pin);
      const updated = await db.user.updateMany({
        where: { id: tenantUserId, deletedAt: null },
        data: { pinHash },
      });
      if (updated.count === 0) {
        throw new SetPinError(
          'USER_NOT_FOUND',
          'El usuario no existe en la base del comercio',
        );
      }
    } finally {
      await db.$disconnect();
    }
    return {
      tenantSlug: tenant.slug,
      tenantUserId,
      cleared: input.pin === null,
    };
  } finally {
    await controlPlane.$disconnect();
  }
}
