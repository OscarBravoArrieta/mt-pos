import { Injectable } from '@nestjs/common';
import { TENANT_ID_KEY, USER_ID_KEY } from '@mt-pos/backend-tenancy';
import { type AppRule, interpolateRules } from '@mt-pos/shared-authz';
import { ClsService } from 'nestjs-cls';
import { RuleLoader } from './rule-loader';
import { createServerAbility, type ServerAbility } from './server-ability';

/** Cuánto vale la lectura de roles de un usuario antes de repetirla. */
export const RULES_CACHE_TTL_MS = 30_000;
export const RULES_CACHE_MAX_ENTRIES = 1_000;

const ABILITY_KEY = 'mt-pos:ability';

interface CachedRules {
  readonly rules: AppRule[] | null;
  readonly expiresAt: number;
}

/**
 * Habilidad CASL de la persona de la petición (token de usuario). Las reglas
 * salen de sus roles en la base del tenant, con un caché corto: un cambio de
 * rol se nota a más tardar en `RULES_CACHE_TTL_MS`, sin esperar a que venza
 * el token. Dentro de una petición la habilidad se calcula una sola vez
 * (nestjs-cls, regla 8).
 */
@Injectable()
export class AbilityService {
  private readonly cache = new Map<string, CachedRules>();

  constructor(
    private readonly cls: ClsService,
    private readonly loader: RuleLoader,
  ) {}

  /** Reloj del caché; las pruebas lo reemplazan. */
  protected now(): number {
    return Date.now();
  }

  /** `null` si la petición no es de una persona o la persona no puede entrar. */
  async current(): Promise<ServerAbility | null> {
    const stored = this.cls.get<ServerAbility | null | undefined>(ABILITY_KEY);
    if (stored !== undefined) return stored;
    const rules = await this.currentRules();
    const ability = rules ? createServerAbility(rules) : null;
    this.cls.set(ABILITY_KEY, ability);
    return ability;
  }

  /** Reglas ya interpoladas para la persona de la petición (para `me`). */
  async currentRules(): Promise<AppRule[] | null> {
    const tenantId = this.cls.get<string | undefined>(TENANT_ID_KEY);
    const userId = this.cls.get<string | undefined>(USER_ID_KEY);
    if (!tenantId || !userId) return null;
    const rules = await this.rulesFor(tenantId, userId);
    return rules ? interpolateRules(rules, { user: { id: userId } }) : null;
  }

  private async rulesFor(
    tenantId: string,
    userId: string,
  ): Promise<AppRule[] | null> {
    const key = `${tenantId}:${userId}`;
    const now = this.now();
    const hit = this.cache.get(key);
    if (hit && hit.expiresAt > now) return hit.rules;
    const rules = await this.loader.load(tenantId, userId);
    this.cache.delete(key);
    if (this.cache.size >= RULES_CACHE_MAX_ENTRIES) {
      // El más antiguo en entrar (orden de inserción del Map).
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, { rules, expiresAt: now + RULES_CACHE_TTL_MS });
    return rules;
  }
}
