// Configuración de Prisma solo para la prueba de Neon: las migraciones reales
// del tenant más una migración expand sintética, copiadas en .data/ por
// `cli.ts migrate expand`. No toca libs/backend/tenancy/prisma.
import { join } from 'node:path';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: join(
    import.meta.dirname,
    '../../libs/backend/tenancy/prisma/tenant/schema.prisma',
  ),
  migrations: { path: join(import.meta.dirname, '.data/migrations-expand') },
  datasource: { url: process.env['TENANT_DATABASE_URL_DIRECT'] },
});
