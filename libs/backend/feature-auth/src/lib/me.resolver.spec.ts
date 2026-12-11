import { ForbiddenException } from '@nestjs/common';
import type { AbilityService } from '@mt-pos/backend-authz';
import {
  TENANT_ID_KEY,
  type TenantPrismaService,
  USER_ID_KEY,
} from '@mt-pos/backend-tenancy';
import {
  type AppRule,
  interpolateRules,
  SYSTEM_ROLES,
} from '@mt-pos/shared-authz';
import type { ClsService } from 'nestjs-cls';
import { MeResolver } from './me.resolver';

const TENANT = '0193a5c2-7b1e-7c3a-9d2f-4e5a6b7c8d9e';
const ANA = '0193a5c2-9d3a-7e5c-9f4b-6a7b8c9d0e1f';

function resolver(rules: AppRule[] | null, values: Record<string, string>) {
  const cls = { get: (key: string) => values[key] } as unknown as ClsService;
  const abilities = {
    currentRules: async () => rules,
  } as unknown as AbilityService;
  return new MeResolver(cls, abilities, {} as TenantPrismaService);
}

describe('MeResolver.me', () => {
  it('entrega las reglas de la persona, con su id ya puesto', async () => {
    const rules = interpolateRules(SYSTEM_ROLES.cajero, { user: { id: ANA } });
    const me = await resolver(rules, {
      [TENANT_ID_KEY]: TENANT,
      [USER_ID_KEY]: ANA,
    }).me();
    expect(me.tenantId).toBe(TENANT);
    expect(me.userId).toBe(ANA);
    expect(me.rules[0]).toEqual({
      action: ['create'],
      subject: ['Sale'],
      conditions: JSON.stringify({ cashierId: ANA }),
      inverted: false,
    });
  });

  it('una caja o un usuario inactivo reciben FORBIDDEN', async () => {
    await expect(
      resolver(null, { [TENANT_ID_KEY]: TENANT, [USER_ID_KEY]: ANA }).me(),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      resolver([], { [TENANT_ID_KEY]: TENANT }).me(),
    ).rejects.toThrow(ForbiddenException);
  });
});
