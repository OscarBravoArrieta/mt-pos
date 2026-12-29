-- Aperturas del cajón sin venta (DrawerOpened, docs/specs/hardware.md §6).
-- La caja aún no maneja turnos: el movimiento puede llegar sin turno, y la
-- terminal, que antes se sabía por él, va en su propia columna. Solo amplía
-- (expand, regla 12): quitar el NOT NULL y agregar una columna que acepta vacío
-- no recorren la tabla. Sin llave foránea a Terminal, como InventoryMovement.
--
-- Orden: antes que el backend que aplica DrawerOpened.
ALTER TABLE "CashMovement" ALTER COLUMN "shiftId" DROP NOT NULL;
ALTER TABLE "CashMovement" ADD COLUMN "terminalId" UUID;
