/**
 * `MigrationRunner` real: `prisma migrate deploy` en un proceso hijo y
 * verificación en `_prisma_migrations`.
 *
 * La cadena directa entra por el entorno del hijo (`TENANT_DATABASE_URL_DIRECT`,
 * la que lee `prisma/tenant/prisma.config.ts`), nunca por argumentos: los
 * argumentos de un proceso se ven en la lista de procesos del sistema.
 *
 * TLS: el motor de migraciones de Prisma (Rust) no es `pg`. No reconoce
 * `sslmode=verify-full`: lo trata como `prefer` y se conecta sin TLS si el
 * servidor lo permite. Y `sslmode=require` cifra pero acepta cualquier
 * certificado. Por eso el hijo recibe `sslmode=require&sslaccept=strict`
 * (comprobado contra un Postgres con certificado autofirmado).
 */
import { spawn } from 'node:child_process';
import { Client } from 'pg';
import type { DeployResult, MigrationRunner } from './migration-ports';
import { prismaErrorCode, summarizeFailure } from './sanitize';
import { checkFindings, TENANT_DATA_CHECKS } from './tenant-data-review';

export interface PrismaMigrationRunnerOptions {
  /** `index.js` del CLI de Prisma (`node_modules/prisma/build/index.js`). */
  readonly prismaCli: string;
  /** `prisma.config.ts` del esquema del tenant. */
  readonly prismaConfig: string;
  /** Directorio de trabajo del CLI. */
  readonly cwd: string;
  /** Tope por tenant, en ms. Por defecto 10 minutos. */
  readonly timeoutMs?: number;
}

export class PrismaMigrationRunner implements MigrationRunner {
  constructor(private readonly options: PrismaMigrationRunnerOptions) {}

  deploy(directUrl: string): Promise<DeployResult> {
    const { prismaCli, prismaConfig, cwd, timeoutMs = 600_000 } = this.options;
    return new Promise((resolve) => {
      const child = spawn(
        process.execPath,
        [prismaCli, 'migrate', 'deploy', '--config', prismaConfig],
        {
          cwd,
          env: {
            ...process.env,
            TENANT_DATABASE_URL_DIRECT: forSchemaEngine(directUrl),
          },
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );
      let output = '';
      const append = (chunk: Buffer) => {
        // Solo la cola: la salida de un deploy largo no debe crecer sin límite.
        output = (output + chunk.toString('utf8')).slice(-20_000);
      };
      child.stdout.on('data', append);
      child.stderr.on('data', append);
      const timer = setTimeout(() => child.kill(), timeoutMs);
      child.on('error', (error) => {
        clearTimeout(timer);
        resolve({ ok: false, message: summarizeFailure(error.message) });
      });
      child.on('close', (code, signal) => {
        clearTimeout(timer);
        if (code === 0) {
          resolve({ ok: true });
          return;
        }
        const timedOut = signal !== null;
        resolve({
          ok: false,
          code: prismaErrorCode(output),
          message: timedOut
            ? `Sin terminar tras ${Math.round(timeoutMs / 1000)} s`
            : summarizeFailure(output) || `Salió con código ${code}`,
        });
      });
    });
  }

  async appliedMigrations(directUrl: string): Promise<ReadonlySet<string>> {
    const client = new Client({ connectionString: directUrl });
    await client.connect();
    try {
      const { rows } = await client.query<{ name: string }>(
        `SELECT migration_name AS name FROM _prisma_migrations
         WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`,
      );
      return new Set(rows.map((r) => r.name));
    } finally {
      await client.end();
    }
  }

  async reviewData(directUrl: string): Promise<readonly string[]> {
    // Con tope: una red colgada o una consulta que espera un bloqueo no debe
    // dejar al tenant en RUNNING ni la ola sin terminar.
    const client = new Client({
      connectionString: directUrl,
      connectionTimeoutMillis: 30_000,
      statement_timeout: 60_000,
      query_timeout: 70_000,
    });
    await client.connect();
    try {
      const findings: string[] = [];
      for (const check of TENANT_DATA_CHECKS) {
        const { rows } = await client.query<{ detail: string }>(check.sql);
        findings.push(...checkFindings(check, rows.map((r) => r.detail)));
      }
      return findings;
    } finally {
      await client.end();
    }
  }
}

/**
 * Traduce el `sslmode` de `pg` al dialecto del motor de Prisma: si la URL pide
 * TLS verificado, exige TLS y valida certificado y host. Sin `sslmode` (base
 * local, ver `withVerifiedSsl`) la deja igual.
 */
export function forSchemaEngine(databaseUrl: string): string {
  const url = new URL(databaseUrl);
  const mode = url.searchParams.get('sslmode');
  if (mode === 'verify-full' || mode === 'verify-ca' || mode === 'require') {
    url.searchParams.set('sslmode', 'require');
    url.searchParams.set('sslaccept', 'strict');
  }
  return url.toString();
}
