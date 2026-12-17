-- =============================================================================
--  Bitácora de syncPull: rangos DIAN que cambian de terminal o de sucursal
--  (docs/arquitectura.md §2, «Rangos que cambian de terminal»; regla 6).
--  Escrita a mano: Prisma no expresa triggers. Solo cambia funciones y agrega
--  filas a la bitácora (regla 12).
--
--  Antes, un cambio de rango se anotaba solo con la sucursal ACTUAL de su
--  terminal. Si el rango pasaba a una terminal de otra sucursal, la caja
--  anterior nunca se enteraba y seguía numerando con él. Y si la terminal
--  cambiaba de sucursal, sus rangos quedaban anotados con la anterior: la
--  carga desde 0 no los traía.
-- =============================================================================

-- Rango: si cambia de terminal, además una fila global. Le llega a toda caja;
-- syncPull solo le manda los datos a la dueña (a las demás, `data: null`), así
-- que la anterior lo desactiva y las otras no tienen nada que desactivar. Sirve
-- también si el rango se queda sin terminal.
CREATE OR REPLACE FUNCTION change_log_numbering_range() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r "NumberingRange";
  branch UUID;
BEGIN
  IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
  SELECT t."branchId" INTO branch FROM "Terminal" t WHERE t."id" = r."terminalId";
  IF TG_OP = 'UPDATE' AND OLD."terminalId" IS DISTINCT FROM NEW."terminalId" THEN
    PERFORM change_log_write('NumberingRange', r."id"::text, 'UPSERT', NULL);
  END IF;
  PERFORM change_log_write(
    'NumberingRange', r."id"::text,
    CASE WHEN TG_OP = 'DELETE' THEN 'DELETE'::"ChangeOp" ELSE 'UPSERT'::"ChangeOp" END,
    branch
  );
  RETURN NULL;
END $$;

-- Terminal: si cambia de sucursal, sus rangos se anotan con la nueva, para
-- que la carga desde 0 de la caja los traiga. El bloqueo de la bitácora ya lo
-- tomó la sentencia sobre "Terminal".
CREATE OR REPLACE FUNCTION change_log_terminal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM change_log_write('Terminal', OLD."id"::text, 'DELETE', OLD."branchId");
  ELSE
    PERFORM change_log_write('Terminal', NEW."id"::text, 'UPSERT', NEW."branchId");
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."branchId" IS DISTINCT FROM NEW."branchId" THEN
    INSERT INTO "ChangeLog" ("entity", "entityId", "op", "branchId")
    SELECT 'NumberingRange', r."id"::text, 'UPSERT', NEW."branchId"
      FROM "NumberingRange" r
     WHERE r."terminalId" = NEW."id"
     ORDER BY r."id";
  END IF;
  RETURN NULL;
END $$;

-- Relleno: una fila global por cada rango que ya existe. Corrige los cambios
-- de terminal o de sucursal que ya ocurrieron, sin saber cuáles: cada caja
-- recibe sus rangos con datos y desactiva los que ya no son suyos. Toma el
-- bloqueo de la bitácora antes (ver 20261212150000_change_log_taxes).
SELECT pg_advisory_xact_lock(727140001);
INSERT INTO "ChangeLog" ("entity", "entityId", "op", "branchId")
SELECT 'NumberingRange', "id"::text, 'UPSERT', NULL FROM "NumberingRange" ORDER BY "id";
