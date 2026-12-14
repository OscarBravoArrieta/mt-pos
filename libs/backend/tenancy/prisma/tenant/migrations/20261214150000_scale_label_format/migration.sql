-- Formato de la etiqueta de báscula por sucursal (docs/arquitectura.md §3).
-- Solo agrega un tipo y una tabla (expand, regla 12).

-- CreateEnum
CREATE TYPE "ScaleLabelValue" AS ENUM ('WEIGHT', 'PRICE');

-- CreateTable
CREATE TABLE "ScaleLabelFormat" (
    "id" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "prefix" TEXT NOT NULL,
    "pluLength" INTEGER NOT NULL DEFAULT 5,
    "valueLength" INTEGER NOT NULL DEFAULT 5,
    "valueKind" "ScaleLabelValue" NOT NULL DEFAULT 'WEIGHT',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "ScaleLabelFormat_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ScaleLabelFormat_branchId_idx" ON "ScaleLabelFormat"("branchId");

-- AddForeignKey
ALTER TABLE "ScaleLabelFormat" ADD CONSTRAINT "ScaleLabelFormat_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Un formato que la caja no puede leer no se guarda: el prefijo son dígitos
-- y prefijo, PLU, valor y dígito de control caben en los 13 dígitos.
-- Prisma no expresa CHECK: va escrito a mano, como los triggers.
ALTER TABLE "ScaleLabelFormat" ADD CONSTRAINT "ScaleLabelFormat_layout_check" CHECK (
  "prefix" ~ '^[0-9]{1,3}$'
  AND "pluLength" BETWEEN 1 AND 6
  AND "valueLength" BETWEEN 1 AND 6
  AND length("prefix") + "pluLength" + "valueLength" + 1 <= 13
);
