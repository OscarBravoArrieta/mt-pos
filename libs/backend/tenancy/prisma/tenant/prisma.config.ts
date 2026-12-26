// Configuración de Prisma 7 para el esquema de la base de cada cliente.
// Uso: npx prisma <comando> --config libs/backend/tenancy/prisma/tenant/prisma.config.ts
//
// Las URLs salen de variables de entorno (regla 13): nunca se escriben aquí.
// En desarrollo se leen del archivo .env de la raíz (ignorado por git); ver
// .env.example. Sin ellas, `validate` y `generate` funcionan igual; las
// migraciones necesitan la URL directa (sin pooler) de Neon.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from 'prisma/config';
import { withMigrationLockTimeout } from '../../src/lib/migrations/lock-timeout';

const envFile = join(import.meta.dirname, '../../../../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

// Una variable vacía en .env cuenta como «no definida»: Prisma rechaza URLs vacías.
const optional = (name: string) => process.env[name] || undefined;

export default defineConfig({
  schema: join(import.meta.dirname, 'schema.prisma'),
  migrations: { path: join(import.meta.dirname, 'migrations') },
  datasource: {
    // Con lock_timeout: una migración que espera el bloqueo de una tabla
    // ocupada se rinde en vez de frenar el sync (docs/specs/tenancy.md).
    url: withMigrationLockTimeout(optional('TENANT_DATABASE_URL_DIRECT')),
    shadowDatabaseUrl: optional('TENANT_SHADOW_DATABASE_URL'),
  },
});
