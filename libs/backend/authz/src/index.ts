// Permisos por rol en el backend: CASL sobre las reglas de shared-authz.
export { AuthzModule } from './lib/authz.module';
export { AbilityService, RULES_CACHE_TTL_MS } from './lib/ability.service';
export { AbilityGuard, CheckAbility } from './lib/check-ability';
export { RuleLoader } from './lib/rule-loader';
export {
  accessibleBy,
  createServerAbility,
  type ServerAbility,
} from './lib/server-ability';
export {
  GQL_THROTTLE_TTL_MS,
  GqlThrottlerGuard,
} from './lib/gql-throttler.guard';
