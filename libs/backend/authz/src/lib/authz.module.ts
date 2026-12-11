import { Global, Module } from '@nestjs/common';
import { AbilityService } from './ability.service';
import { AbilityGuard } from './check-ability';
import { PrismaRuleLoader, RuleLoader } from './rule-loader';

/**
 * Permisos por rol (docs/arquitectura.md §5, «Permisos por rol»). Global: los
 * módulos de negocio usan `@CheckAbility` y `AbilityService` sin importarlo.
 * Requiere `TenancyModule`.
 */
@Global()
@Module({
  providers: [
    AbilityService,
    AbilityGuard,
    { provide: RuleLoader, useClass: PrismaRuleLoader },
  ],
  exports: [AbilityService, AbilityGuard],
})
export class AuthzModule {}
