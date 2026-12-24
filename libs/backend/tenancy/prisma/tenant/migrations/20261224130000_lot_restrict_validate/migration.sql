-- Valida las llaves de lote que 20261222120000_lot_restrict creó NOT VALID
-- (docs/specs/inventario.md, «Lotes»). Va en su propia migración, y por eso en
-- su propia transacción: VALIDATE CONSTRAINT toma SHARE UPDATE EXCLUSIVE sobre
-- la tabla que revisa, que no frena lecturas ni escrituras, y ROW SHARE sobre
-- "Lot". En el mismo archivo que el DROP CONSTRAINT habría recorrido las tablas
-- con el ACCESS EXCLUSIVE del DROP puesto (revisión de migraciones del 24 dic
-- 2026).
--
-- Ninguna fila puede fallar: con ON DELETE SET NULL todo "lotId" apuntaba a un
-- lote que existe o era NULL. Si una fallara, la migración se detiene en ese
-- tenant (FAILED); las llaves siguen rigiendo para filas nuevas mientras se
-- revisa.
--
-- Orden: SaleLine antes que InventoryMovement, el mismo del push de ventas.
ALTER TABLE "SaleLine" VALIDATE CONSTRAINT "SaleLine_lotId_fkey";
ALTER TABLE "InventoryMovement" VALIDATE CONSTRAINT "InventoryMovement_lotId_fkey";
ALTER TABLE "StockBalance" VALIDATE CONSTRAINT "StockBalance_lotId_fkey";
ALTER TABLE "GoodsReceiptLine" VALIDATE CONSTRAINT "GoodsReceiptLine_lotId_fkey";
ALTER TABLE "StockTransferLine" VALIDATE CONSTRAINT "StockTransferLine_lotId_fkey";
