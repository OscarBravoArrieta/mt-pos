-- Emparejamiento de cajas (docs/arquitectura.md §5). Solo agrega: expand.
-- CreateTable
CREATE TABLE "DevicePairingCode" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "terminalId" UUID NOT NULL,
    "terminalName" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "replace" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),

    CONSTRAINT "DevicePairingCode_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DevicePairingCode_codeHash_key" ON "DevicePairingCode"("codeHash");

-- CreateIndex
CREATE INDEX "DevicePairingCode_tenantId_idx" ON "DevicePairingCode"("tenantId");

-- AddForeignKey
ALTER TABLE "DevicePairingCode" ADD CONSTRAINT "DevicePairingCode_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

