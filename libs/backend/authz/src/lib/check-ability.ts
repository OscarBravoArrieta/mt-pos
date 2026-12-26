import {
  applyDecorators,
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Action, Subject } from '@mt-pos/shared-authz';
import { AbilityService } from './ability.service';

const REQUIRED_KEY = 'mt-pos:ability-required';

interface Requirement {
  readonly action: Action;
  readonly subject: Subject;
}

/**
 * Exige que la persona pueda hacer `action` sobre `subject`. Se comprueba el
 * tipo: si alguna regla lo permite (aunque sea con condiciones), pasa; las
 * filas concretas se filtran en la consulta con `accessibleBy`.
 *
 * Corre después del guard global de acceso. Un token de caja no tiene
 * persona: recibe FORBIDDEN.
 */
export const CheckAbility = (
  action: Action,
  subject: Subject,
): MethodDecorator & ClassDecorator =>
  applyDecorators(
    SetMetadata(REQUIRED_KEY, { action, subject } satisfies Requirement),
    UseGuards(AbilityGuard),
  );

@Injectable()
export class AbilityGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly abilities: AbilityService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<Requirement | undefined>(
      REQUIRED_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!required) return true;
    const ability = await this.abilities.current();
    if (!ability?.can(required.action, required.subject)) {
      // GraphQL lo entrega con extensions.code = FORBIDDEN.
      throw new ForbiddenException('Sin permiso para esta operación');
    }
    return true;
  }
}
