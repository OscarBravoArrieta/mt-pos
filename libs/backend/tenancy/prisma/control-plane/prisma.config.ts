// Configuración de Prisma 7 para el esquema del plano de control (base central).
// Uso: npx prisma <comando> --config libs/backend/tenancy/prisma/control-plane/prisma.config.ts
//
// Las URLs salen de variables de entorno (regla 13): nunca se escriben aquí.
// En desarrollo se leen del archivo .env de la raíz (ignorado por git); ver
// .env.example. Las migraciones usan la URL directa, sin pooler.
//
// Ojo: sin una URL, `prisma migrate diff` termina sin salida y con código 0 (el
// motor falla en silencio). Para generar SQL sin base de datos basta una URL
// cualquiera en CONTROL_PLANE_DATABASE_URL_DIRECT: `diff --from-empty` no se conecta.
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
    url: withMigrationLockTimeout(
      optional('CONTROL_PLANE_DATABASE_URL_DIRECT'),
    ),
    shadowDatabaseUrl: optional('CONTROL_PLANE_SHADOW_DATABASE_URL'),
  },
});
