-- Copia de la clase y del código DIAN del tributo en cada impuesto de línea.
-- Solo agrega columnas opcionales (expand, regla 12): las cajas anteriores
-- no las envían y sus ventas quedan con nulo.
ALTER TABLE "SaleLineTax" ADD COLUMN "kind" "TaxKind";
ALTER TABLE "SaleLineTax" ADD COLUMN "dianTaxCode" TEXT;
