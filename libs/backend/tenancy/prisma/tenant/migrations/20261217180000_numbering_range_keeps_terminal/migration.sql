-- =============================================================================
--  Un rango DIAN asignado no cambia de terminal (regla 6; docs/arquitectura.md
--  §2, «Rangos: no se mueven, se parten»). Escrita a mano: Prisma no expresa
--  triggers. Solo agrega una función y un trigger (regla 12).
--
--  El servidor no sabe cuántos números consumió la caja: `nextNumber` lo mueve
--  solo la venta en la caja (regla 6), y la caja puede tener ventas sin red
--  que aún no envía. Si el rango pasara a otra terminal, esa caja abriría su
--  cursor desde un número que la anterior ya usó. Para pasar números a otra
--  caja se cierra el rango en la anterior y se crea uno nuevo, con otro
--  `rangeFrom`, para la otra.
--
--  Se permite:
--  - Asignar un rango sin terminal, si ningún documento fiscal lo usó.
--  - Que quede sin terminal porque su terminal se borró (ON DELETE SET NULL).
--    Una terminal con ventas sincronizadas no se puede borrar (Sale la
--    referencia con RESTRICT).
-- =============================================================================

CREATE FUNCTION numbering_range_keep_terminal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."terminalId" IS NOT DISTINCT FROM NEW."terminalId" THEN
    RETURN NEW;
  END IF;
  IF OLD."terminalId" IS NULL THEN
    IF EXISTS (SELECT 1 FROM "FiscalDocument" d WHERE d."numberingRangeId" = NEW."id") THEN
      RAISE EXCEPTION 'El rango % ya tiene documentos fiscales: no se asigna a otra terminal; cree un rango nuevo', NEW."id"
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- Su terminal se borró: la llave foránea lo deja sin terminal.
  IF NEW."terminalId" IS NULL
     AND NOT EXISTS (SELECT 1 FROM "Terminal" t WHERE t."id" = OLD."terminalId") THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'El rango % ya es de la terminal %: no se mueve; ciérrelo y cree un rango nuevo para la otra terminal', NEW."id", OLD."terminalId"
    USING ERRCODE = 'check_violation';
END $$;

CREATE TRIGGER "NumberingRange_keep_terminal" BEFORE UPDATE OF "terminalId" ON "NumberingRange"
  FOR EACH ROW EXECUTE FUNCTION numbering_range_keep_terminal();
