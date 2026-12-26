-- Revisión de datos después de migrar cada tenant (docs/specs/tenancy.md,
-- «Migraciones a cientos de bases»). Solo agrega: expand.
-- AlterTable
ALTER TABLE "MigrationRunTenant" ADD COLUMN     "reviewFindings" TEXT[] DEFAULT ARRAY[]::TEXT[];
