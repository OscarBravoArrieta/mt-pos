-- Login de app-admin (docs/arquitectura.md §5). Solo agrega: expand.
-- AlterTable
ALTER TABLE "RefreshToken" ADD COLUMN     "familyId" UUID,
ADD COLUMN     "persistent" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "replacedById" UUID,
ADD COLUMN     "tenantId" UUID;

-- CreateTable
CREATE TABLE "UserActivation" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdBy" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),

    CONSTRAINT "UserActivation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "UserActivation_tokenHash_key" ON "UserActivation"("tokenHash");

-- CreateIndex
CREATE INDEX "UserActivation_userId_idx" ON "UserActivation"("userId");

-- CreateIndex
CREATE INDEX "RefreshToken_familyId_idx" ON "RefreshToken"("familyId");

-- AddForeignKey
ALTER TABLE "UserActivation" ADD CONSTRAINT "UserActivation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "PlatformUser"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

