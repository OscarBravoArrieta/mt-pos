-- Lotes (revisión del PR #33). Un lote referenciado por movimientos, saldos o
-- líneas de venta, compra o traslado no se puede borrar: esos hechos son
-- inmutables (regla 2) y con ON DELETE SET NULL borrar el lote les quitaba el
-- lote en silencio y descuadraba StockBalance. Ahora la base lo rechaza
-- (RESTRICT) y el lote se retira con borrado lógico (deletedAt), que viaja
-- por sync como el resto de los datos maestros.
--
-- Expand (regla 12): solo agrega una columna que acepta vacío y endurece las
-- llaves foráneas; no cambia columnas. Las llaves se crean NOT VALID y luego se
-- validan, para no bloquear escrituras mientras se revisan las filas
-- existentes (ninguna puede violar RESTRICT: hoy todas apuntan a un lote que
-- existe o son NULL).
ALTER TABLE "Lot" ADD COLUMN "deletedAt" TIMESTAMP(3);

ALTER TABLE "InventoryMovement" DROP CONSTRAINT "InventoryMovement_lotId_fkey";
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_lotId_fkey" FOREIGN KEY ("lotId") REFERENCES "Lot"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "InventoryMovement" VALIDATE CONSTRAINT "InventoryMovement_lotId_fkey";

ALTER TABLE "StockBalance" DROP CONSTRAINT "StockBalance_lotId_fkey";
ALTER TABLE "StockBalance" ADD CONSTRAINT "StockBalance_lotId_fkey" FOREIGN KEY ("lotId") REFERENCES "Lot"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "StockBalance" VALIDATE CONSTRAINT "StockBalance_lotId_fkey";

ALTER TABLE "GoodsReceiptLine" DROP CONSTRAINT "GoodsReceiptLine_lotId_fkey";
ALTER TABLE "GoodsReceiptLine" ADD CONSTRAINT "GoodsReceiptLine_lotId_fkey" FOREIGN KEY ("lotId") REFERENCES "Lot"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "GoodsReceiptLine" VALIDATE CONSTRAINT "GoodsReceiptLine_lotId_fkey";

ALTER TABLE "StockTransferLine" DROP CONSTRAINT "StockTransferLine_lotId_fkey";
ALTER TABLE "StockTransferLine" ADD CONSTRAINT "StockTransferLine_lotId_fkey" FOREIGN KEY ("lotId") REFERENCES "Lot"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "StockTransferLine" VALIDATE CONSTRAINT "StockTransferLine_lotId_fkey";

ALTER TABLE "SaleLine" DROP CONSTRAINT "SaleLine_lotId_fkey";
ALTER TABLE "SaleLine" ADD CONSTRAINT "SaleLine_lotId_fkey" FOREIGN KEY ("lotId") REFERENCES "Lot"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "SaleLine" VALIDATE CONSTRAINT "SaleLine_lotId_fkey";
