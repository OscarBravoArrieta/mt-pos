/**
 * Habilidad del backend: las mismas reglas de `@mt-pos/shared-authz`, leídas
 * con `@casl/prisma` para que `accessibleBy` las convierta en filtros `where`
 * de Prisma. Se usa `@casl/prisma/runtime` porque el cliente del tenant se
 * genera en una ruta propia, no en `@prisma/client`.
 */
import type { Ability, RawRuleOf } from '@casl/ability';
import {
  accessibleBy,
  createPrismaAbility,
  type PrismaQueryOf,
} from '@casl/prisma/runtime';
import type { Prisma } from '@mt-pos/backend-tenancy';
import type { Action, AppRule, Subject } from '@mt-pos/shared-authz';

type PrismaQuery = PrismaQueryOf<Prisma.TypeMap>;

export type ServerAbility = Ability<[Action, Subject], PrismaQuery>;

export function createServerAbility(rules: readonly AppRule[]): ServerAbility {
  // Las condiciones de shared-authz son igualdades simples, válidas como
  // `where` de Prisma; el tipo de CASL no puede verificarlo.
  return createPrismaAbility<ServerAbility>(
    rules as unknown as RawRuleOf<ServerAbility>[],
  );
}

/** Filtro `where` con lo que la habilidad permite (`accessibleBy`). */
export { accessibleBy };
