import { Injectable, Logger } from '@nestjs/common';
import { TenantPrismaService } from '@mt-pos/backend-tenancy';
import { type AppRule, rulesFromRoles } from '@mt-pos/shared-authz';

/** Reglas de un usuario del tenant; `null` si el usuario no puede entrar. */
export abstract class RuleLoader {
  abstract load(tenantId: string, userId: string): Promise<AppRule[] | null>;
}

/**
 * Lee los roles del `User` en la base del tenant. Un usuario inactivo o
 * borrado no tiene reglas. Una regla que no se entiende se descarta, o niega
 * todo si es una prohibición (`rulesFromRoles`), con aviso en el log.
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
    const { rules, problems } = rulesFromRoles(user.roles.map((r) => r.role));
    for (const problem of problems) {
      this.logger.warn(`Tenant ${tenantId}: ${problem}`);
    }
    return rules;
  }
}
