-- Copia completa de la tarifa aplicada en cada impuesto de la venta (regla
-- 10): versión (rateId), cálculo y unidad gravada. Solo agrega columnas que
-- aceptan vacío (expand, regla 12): las ventas de cajas anteriores quedan con
-- NULL. Sin llave foránea a TaxRate, a propósito: una venta que ya ocurrió no
-- se frena porque el servidor no tenga la tarifa; queda como incidencia.
ALTER TABLE "SaleLineTax" ADD COLUMN "rateId" UUID;
ALTER TABLE "SaleLineTax" ADD COLUMN "calculation" "TaxCalculation";
ALTER TABLE "SaleLineTax" ADD COLUMN "unitBasis" TEXT;
