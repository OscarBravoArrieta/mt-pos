import { Injectable, Logger } from '@nestjs/common';
import { TenantPrismaService } from '@mt-pos/backend-tenancy';
import {
  type AppRule,
  InvalidRuleError,
  parseRules,
} from '@mt-pos/shared-authz';

/** Reglas de un usuario del tenant; `null` si el usuario no puede entrar. */
export abstract class RuleLoader {
  abstract load(tenantId: string, userId: string): Promise<AppRule[] | null>;
}

/**
 * Lee los roles del `User` en la base del tenant. Un usuario inactivo o
 * borrado no tiene reglas. Un rol con reglas que no se entienden se ignora
 * (con aviso en el log): mejor un permiso de menos que uno de más.
 *
 * MVP: una sucursal. Los roles con `branchId` se suman sin distinguir
 * sucursal; al llegar las sucursales, la sucursal entra en el contexto.
 */
@Injectable()
export class PrismaRuleLoader extends RuleLoader {
  private readonly logger = new Logger(PrismaRuleLoader.name);

  constructor(private readonly tenants: TenantPrismaService) {
    super();
  }

  async load(tenantId: string, userId: string): Promise<AppRule[] | null> {
    const db = await this.tenants.clientFor(tenantId);
    const user = await db.user.findFirst({
      where: { id: userId, active: true, deletedAt: null },
      select: {
        roles: {
          where: { role: { deletedAt: null } },
          select: { role: { select: { id: true, rules: true } } },
        },
      },
    });
    if (!user) return null;
    return user.roles.flatMap(({ role }) => {
      try {
        return parseRules(role.rules);
      } catch (error) {
        if (!(error instanceof InvalidRuleError)) throw error;
        this.logger.warn(
          `Rol ${role.id} del tenant ${tenantId} ignorado: ${error.message}`,
        );
        return [];
      }
    });
  }
}
