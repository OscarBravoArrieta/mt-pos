-- Lotes (revisión del PR #33). Un lote referenciado por movimientos, saldos o
-- líneas de venta, compra o traslado no se puede borrar: esos hechos son
-- inmutables (regla 2) y con ON DELETE SET NULL borrar el lote les quitaba el
-- lote en silencio y descuadraba StockBalance. Ahora la base lo rechaza
-- (RESTRICT) y el lote se retira con borrado lógico (deletedAt). Hoy Lot no
-- viaja a la caja (no está en syncPull ni tiene trigger de ChangeLog): el día
-- que viaje, se le agrega su trigger como a los demás datos maestros.
--
-- Expand (regla 12): solo agrega una columna que acepta vacío y endurece las
-- llaves foráneas; no cambia columnas. Las llaves se crean NOT VALID y aquí
-- NO se validan: Prisma aplica el archivo en una sola transacción y cada DROP
-- CONSTRAINT deja la tabla en ACCESS EXCLUSIVE hasta el COMMIT, así que un
-- VALIDATE en este archivo recorrería SaleLine e InventoryMovement sin dejar
-- leer ni escribir (revisión de migraciones del 24 dic 2026). La validación va
-- en 20261224130000_lot_restrict_validate, en su propia transacción. Mientras
-- tanto la llave ya rige para toda fila nueva o modificada.
--
-- Orden: SaleLine antes que InventoryMovement, el mismo en que el push de una
-- venta escribe (sale-completed.handler.ts), para no interbloquearse con él.
ALTER TABLE "Lot" ADD COLUMN "deletedAt" TIMESTAMP(3);

ALTER TABLE "SaleLine" DROP CONSTRAINT "SaleLine_lotId_fkey";
ALTER TABLE "SaleLine" ADD CONSTRAINT "SaleLine_lotId_fkey" FOREIGN KEY ("lotId") REFERENCES "Lot"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

ALTER TABLE "InventoryMovement" DROP CONSTRAINT "InventoryMovement_lotId_fkey";
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_lotId_fkey" FOREIGN KEY ("lotId") REFERENCES "Lot"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

ALTER TABLE "StockBalance" DROP CONSTRAINT "StockBalance_lotId_fkey";
ALTER TABLE "StockBalance" ADD CONSTRAINT "StockBalance_lotId_fkey" FOREIGN KEY ("lotId") REFERENCES "Lot"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

ALTER TABLE "GoodsReceiptLine" DROP CONSTRAINT "GoodsReceiptLine_lotId_fkey";
ALTER TABLE "GoodsReceiptLine" ADD CONSTRAINT "GoodsReceiptLine_lotId_fkey" FOREIGN KEY ("lotId") REFERENCES "Lot"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

ALTER TABLE "StockTransferLine" DROP CONSTRAINT "StockTransferLine_lotId_fkey";
ALTER TABLE "StockTransferLine" ADD CONSTRAINT "StockTransferLine_lotId_fkey" FOREIGN KEY ("lotId") REFERENCES "Lot"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
