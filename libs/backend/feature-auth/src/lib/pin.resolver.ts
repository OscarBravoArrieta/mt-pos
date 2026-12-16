import { UseGuards } from '@nestjs/common';
import { Args, Mutation, Resolver } from '@nestjs/graphql';
import { Throttle } from '@nestjs/throttler';
import {
  CheckAbility,
  GQL_THROTTLE_TTL_MS,
  GqlThrottlerGuard,
} from '@mt-pos/backend-authz';
import {
  PLATFORM_USER_ID_KEY,
  TenantPrismaService,
  USER_ID_KEY,
  UserAuthService,
} from '@mt-pos/backend-tenancy';
import { hashPin, pinProblem } from '@mt-pos/shared-authz';
import type { PinErrorCode } from '@mt-pos/shared-contracts';
import { isUuid } from '@mt-pos/shared-domain';
import { GraphQLError } from 'graphql';
import { ClsService } from 'nestjs-cls';

/** Al navegador solo le llega el código; el motivo no sale del servidor. */
function pinError(code: PinErrorCode, message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code } });
}

/**
 * PIN de la caja (docs/arquitectura.md §5, «Usuarios con PIN en la caja»).
 * El PIN viaja a las cajas por syncPull, como hash; nunca en claro.
 */
@Resolver()
export class PinResolver {
  constructor(
    private readonly cls: ClsService,
    private readonly tenants: TenantPrismaService,
    private readonly auth: UserAuthService,
  ) {}

  /**
   * La persona de la sesión pone su PIN. Pide la contraseña actual: una
   * sesión abierta y olvidada no basta para cambiarlo. Límite de intentos
   * por IP, porque prueba la contraseña.
   */
  @Throttle({ default: { limit: 10, ttl: GQL_THROTTLE_TTL_MS } })
  @UseGuards(GqlThrottlerGuard)
  @Mutation(() => Boolean)
  async setMyPin(
    @Args('pin') pin: string,
    @Args('password') password: string,
  ): Promise<boolean> {
    const userId = this.cls.get<string | undefined>(USER_ID_KEY);
    const platformUserId = this.cls.get<string | undefined>(
      PLATFORM_USER_ID_KEY,
    );
    if (!userId || !platformUserId) {
      throw pinError('FORBIDDEN', 'Solo para personas con acceso al comercio');
    }
    const problem = pinProblem(pin);
    if (problem === 'FORMAT') {
      throw pinError('PIN_FORMAT', 'El PIN debe tener 6 dígitos');
    }
    if (problem === 'TRIVIAL') {
      throw pinError('PIN_TRIVIAL', 'El PIN es demasiado fácil');
    }
    if (!(await this.auth.confirmPassword(platformUserId, password))) {
      throw pinError('INVALID_CREDENTIALS', 'Contraseña errada');
    }
    const db = await this.tenants.client();
    const updated = await db.user.updateMany({
      where: { id: userId, active: true, deletedAt: null },
      data: { pinHash: await hashPin(pin) },
    });
    if (updated.count === 0) {
      throw pinError('FORBIDDEN', 'Usuario inactivo en el comercio');
    }
    return true;
  }

  /**
   * Borra el PIN de otra persona (p. ej. alguien lo vio): deja de entrar a
   * la caja en su próximo syncPull y debe ponerlo de nuevo.
   */
  @CheckAbility('update', 'User')
  @Mutation(() => Boolean)
  async resetUserPin(@Args('userId') userId: string): Promise<boolean> {
    if (!isUuid(userId)) {
      throw pinError('USER_NOT_FOUND', 'Usuario desconocido');
    }
    const db = await this.tenants.client();
    const updated = await db.user.updateMany({
      where: { id: userId, deletedAt: null },
      data: { pinHash: null },
    });
    if (updated.count === 0) {
      throw pinError('USER_NOT_FOUND', 'Usuario desconocido');
    }
    return true;
  }
}
