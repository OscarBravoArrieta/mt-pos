-- Revocar cajas y suspender comercios (docs/arquitectura.md §5). Solo agrega: expand.
-- AlterTable
ALTER TABLE "DeviceRegistration" ADD COLUMN     "revokeReason" TEXT,
ADD COLUMN     "revokedBy" UUID;

-- CreateTable
CREATE TABLE "TenantStatusChange" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "fromStatus" "TenantStatus" NOT NULL,
    "toStatus" "TenantStatus" NOT NULL,
    "reason" TEXT NOT NULL,
    "changedBy" UUID NOT NULL,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TenantStatusChange_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TenantStatusChange_tenantId_changedAt_idx" ON "TenantStatusChange"("tenantId", "changedAt");

-- AddForeignKey
ALTER TABLE "TenantStatusChange" ADD CONSTRAINT "TenantStatusChange_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
