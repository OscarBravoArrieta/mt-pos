/**
 * Aplica las migraciones a una base y verifica el resultado. Lo comparten el
 * job por oleadas y el alta de tenants.
 *
 * - `connect_timeout=30`: un cómputo de Neon suspendido tarda en despertar.
 * - Reintento ante `P1001` (no se alcanzó el servidor).
 * - Verificación por nombre: todas las migraciones del repo deben estar
 *   aplicadas en `_prisma_migrations`.
 */
import type { MigrationApplier } from './migration-ports';
import { redactConnectionDetails } from './sanitize';

export interface ApplyMigrationsOptions {
  /** Intentos ante P1001. Por defecto 3. */
  readonly maxAttempts?: number;
  /** Espera entre intentos, en ms. Por defecto 5000. */
  readonly retryDelayMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface ApplyMigrationsResult {
  /** Sin error: todas aplicadas y verificadas. El texto ya no tiene datos de conexión. */
  readonly error?: string;
  readonly attempts: number;
}

export async function applyMigrations(
  runner: MigrationApplier,
  directUrl: string,
  migrations: readonly string[],
  options: ApplyMigrationsOptions = {},
): Promise<ApplyMigrationsResult> {
  const sleep =
    options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const maxAttempts = options.maxAttempts ?? 3;
  let attempts = 0;
  try {
    const url = withConnectTimeout(directUrl);
    let result = await runner.deploy(url);
    attempts = 1;
    while (!result.ok && result.code === 'P1001' && attempts < maxAttempts) {
      await sleep(options.retryDelayMs ?? 5_000);
      attempts++;
      result = await runner.deploy(url);
    }
    if (!result.ok) {
      return {
        error: describeDeployFailure(result.code, result.message),
        attempts,
      };
    }
    const applied = await runner.appliedMigrations(url);
    const missing = migrations.filter((name) => !applied.has(name));
    if (missing.length) {
      const sample = missing.slice(0, 3).join(', ');
      return {
        error: `Verificación: faltan ${missing.length} migraciones (${sample}${missing.length > 3 ? ', …' : ''})`,
        attempts,
      };
    }
    return { attempts };
  } catch (caught) {
    return { error: describeError(caught), attempts };
  }
}

/** Tipo y mensaje de un error, sin URLs ni hosts. */
export function describeError(caught: unknown): string {
  return caught instanceof Error
    ? `${caught.name}: ${redactConnectionDetails(caught.message)}`
    : 'Error desconocido';
}

function withConnectTimeout(url: string): string {
  const parsed = new URL(url);
  if (!parsed.searchParams.has('connect_timeout')) {
    parsed.searchParams.set('connect_timeout', '30');
  }
  return parsed.toString();
}

/**
 * `P1000: mensaje`, sin repetir el código cuando Prisma ya lo trae en el
 * mensaje (`Error: P1000: ...`).
 */
function describeDeployFailure(code?: string, message?: string): string {
  const text = message?.replace(/^Error:\s*/, '');
  if (code && text?.startsWith(`${code}:`)) return text;
  return [code, text].filter(Boolean).join(': ') || 'migrate deploy falló';
}
