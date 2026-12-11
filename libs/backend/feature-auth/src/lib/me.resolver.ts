import { ForbiddenException } from '@nestjs/common';
import { Query, Resolver } from '@nestjs/graphql';
import {
  AbilityService,
  accessibleBy,
  CheckAbility,
} from '@mt-pos/backend-authz';
import {
  TENANT_ID_KEY,
  TenantPrismaService,
  USER_ID_KEY,
} from '@mt-pos/backend-tenancy';
import type { AppRule } from '@mt-pos/shared-authz';
import { ClsService } from 'nestjs-cls';
import {
  MeObject,
  type PermissionRuleObject,
  RoleObject,
} from './graphql/me.types';

const list = <T>(value: T | readonly T[]): T[] =>
  Array.isArray(value) ? [...value] : [value as T];

/**
 * La persona de la sesión y sus permisos, para que app-admin oculte lo que no
 * puede usar. La decisión final siempre la toma el servidor (`@CheckAbility`).
 */
@Resolver()
export class MeResolver {
  constructor(
    private readonly cls: ClsService,
    private readonly abilities: AbilityService,
    private readonly tenants: TenantPrismaService,
  ) {}

  @Query(() => MeObject)
  async me(): Promise<MeObject> {
    const rules = await this.abilities.currentRules();
    const userId = this.cls.get<string | undefined>(USER_ID_KEY);
    if (!rules || !userId) {
      // Token de caja, o usuario inactivo en el comercio.
      throw new ForbiddenException('Solo para personas con acceso al comercio');
    }
    return {
      tenantId: this.cls.get<string>(TENANT_ID_KEY),
      userId,
      rules: rules.map(toRuleObject),
    };
  }

  /** Roles del comercio (solo quien puede leerlos: admin). */
  @CheckAbility('read', 'Role')
  @Query(() => [RoleObject])
  async roles(): Promise<RoleObject[]> {
    const ability = await this.abilities.current();
    const db = await this.tenants.client();
    return db.role.findMany({
      where: {
        AND: [
          // `current()` no es null: el guard ya lo comprobó.
          ability ? accessibleBy(ability, 'read').ofType('Role') : {},
          { deletedAt: null },
        ],
      },
      select: { id: true, name: true, isSystem: true },
      orderBy: { name: 'asc' },
    });
  }
}

function toRuleObject(rule: AppRule): PermissionRuleObject {
  return {
    action: list(rule.action),
    subject: list(rule.subject ?? 'all'),
    conditions: rule.conditions ? JSON.stringify(rule.conditions) : null,
    inverted: rule.inverted === true,
  };
}
