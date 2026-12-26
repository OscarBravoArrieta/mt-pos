-- =============================================================================
--  Rangos DIAN que no se parten ni se solapan (regla 6; revisión del PR #41;
--  docs/specs/protocolo-sync.md, «Rangos DIAN»). Escrita a mano: Prisma no
--  expresa triggers. Expand (regla 12): agrega una función y un trigger y
--  endurece una llave foránea; no cambia columnas.
--
--  El trigger NumberingRange_keep_terminal impide mover un rango asignado,
--  pero dejaba otras dos formas de repetir números que una caja pudo usar sin
--  red:
--  1. Crear un rango que se solapa con otro del mismo (documentType, prefix),
--     o encoger o correr uno asignado para «partirlo». La salida documentada
--     («ciérrelo y cree otro») repetía números igual que moverlo.
--  2. Borrar la terminal: con ON DELETE SET NULL, su rango quedaba sin
--     terminal y, si la caja solo había descargado y vendido sin red (sin
--     Sale ni FiscalDocument en el servidor), se podía asignar a otra.
--
--  Ahora:
--  - Dos rangos del mismo (documentType, prefix) no se solapan, activos o
--    no. Un rango nuevo para otra caja sale de otra resolución o de otro
--    prefijo, nunca de partir uno asignado.
--  - Un rango asignado a una terminal, o que ya tiene documentos fiscales,
--    no cambia documentType, prefix ni rangeFrom, no baja rangeTo y no se
--    borra. Se cierra con active = false.
--  - Una terminal con rangos no se borra (RESTRICT); se da de baja con
--    deletedAt.
--  - Columna nueva "assignedAt": se llena la primera vez que el rango recibe
--    una terminal y no se borra. Un rango con assignedAt cuenta como en uso
--    aunque ya no tenga terminal, y no se asigna a otra. Así quedan cubiertos
--    los rangos que perdieron su terminal antes de esta migración (borrada
--    con el ON DELETE SET NULL de antes): el relleno los marca si la
--    bitácora tiene una fila suya con sucursal. La compactación no la borra
--    (solo borra una fila si hay otra más nueva con la misma sucursal, y las
--    de un huérfano llevan sucursal nula). Quedan sin marca los que perdieron
--    su terminal antes de que existiera la bitácora (20261211150000, cuyo
--    relleno los anotó sin sucursal): se marcan a mano con
--    UPDATE ... SET "assignedAt" = now() AT TIME ZONE 'UTC'
--    (docs/specs/protocolo-sync.md).
--
--  - El prefijo se compara sin mayúsculas ni espacios de los lados («SETP»,
--    «setp» y «SETP » son el mismo ante la DIAN), y un rango empieza en 1 o
--    más.
--  - Tampoco cambia el id de un rango asignado: la caja lo tomaría por un
--    rango nuevo y abriría otro cursor desde el inicio.
--
--  Concurrencia: el chequeo de solape toma un bloqueo de transacción por
--  (documentType, prefix) antes de leer. En READ COMMITTED (el nivel por
--  omisión de Postgres, que Prisma no cambia) cada sentencia de la función lee
--  con una instantánea nueva, así que la segunda escritura ve la fila que la
--  primera confirmó. En REPEATABLE READ no la vería: el trigger se niega a
--  correr en ese nivel. (SERIALIZABLE aborta una de las dos.)
--
--  Supera la explicación de 20261217180000_numbering_range_keeps_terminal
--  («ciérrelo y cree otro con otro rangeFrom»; «queda sin terminal si la suya
--  se borró»), que no se edita para no cambiar su checksum.
-- =============================================================================

ALTER TABLE "NumberingRange" ADD COLUMN "assignedAt" TIMESTAMP(3);

-- Relleno. La bitácora de rangos no anota "assignedAt": no genera cambios
-- para las cajas.
UPDATE "NumberingRange" SET "assignedAt" = "createdAt"
 WHERE "terminalId" IS NOT NULL;
-- Huérfanos: una fila de la bitácora con sucursal solo se escribe mientras el
-- rango tiene terminal.
UPDATE "NumberingRange" r
   SET "assignedAt" = seen.first_seen
  FROM (SELECT c."entityId", min(c."changedAt") AS first_seen
          FROM "ChangeLog" c
         WHERE c."entity" = 'NumberingRange' AND c."branchId" IS NOT NULL
         GROUP BY c."entityId") seen
 WHERE r."terminalId" IS NULL
   AND r."assignedAt" IS NULL
   AND seen."entityId" = r."id"::text;

-- Rangos que ya se solapan: no se corrigen solos (los dos pudieron numerar),
-- y fallar aquí detendría la oleada de migraciones. El aviso queda en la
-- salida; el job de migraciones los vuelve a buscar después de cada tenant y
-- los registra para revisión (docs/specs/tenancy.md).
DO $$
DECLARE
  pair RECORD;
BEGIN
  FOR pair IN
    SELECT a."id" AS a_id, b."id" AS b_id, a."documentType", a."prefix"
    FROM "NumberingRange" a
    JOIN "NumberingRange" b
      ON a."documentType" = b."documentType"
     AND upper(btrim(a."prefix")) = upper(btrim(b."prefix"))
     AND a."id" < b."id"
     AND a."rangeFrom" <= b."rangeTo"
     AND b."rangeFrom" <= a."rangeTo"
  LOOP
    RAISE WARNING 'Rangos DIAN solapados (% %): % y %; revisar a mano',
      pair."documentType", pair."prefix", pair.a_id, pair.b_id;
  END LOOP;
END $$;

CREATE FUNCTION numbering_range_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  clash RECORD;
  in_use BOOLEAN;
BEGIN
  IF current_setting('transaction_isolation') = 'repeatable read' THEN
    RAISE EXCEPTION 'Los rangos DIAN no se escriben en REPEATABLE READ: el chequeo de solape no vería los confirmados por otra transacción'
      USING ERRCODE = 'invalid_transaction_state';
  END IF;

  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    in_use := OLD."terminalId" IS NOT NULL
      OR OLD."assignedAt" IS NOT NULL
      OR EXISTS (SELECT 1 FROM "FiscalDocument" d WHERE d."numberingRangeId" = OLD."id");
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF in_use THEN
      RAISE EXCEPTION 'El rango % ya está asignado o tiene documentos fiscales: no se borra; ciérrelo (active = false)', OLD."id"
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD."assignedAt" IS NOT NULL AND NEW."assignedAt" IS DISTINCT FROM OLD."assignedAt" THEN
      RAISE EXCEPTION 'El rango % ya tuvo terminal: assignedAt no cambia', OLD."id"
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."terminalId" IS NULL AND NEW."terminalId" IS NOT NULL AND OLD."assignedAt" IS NOT NULL THEN
      RAISE EXCEPTION 'El rango % ya fue de una terminal (pudo numerar sin red): no se asigna a otra; use otra resolución u otro prefijo', OLD."id"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- La marca nace con la primera terminal (hora UTC, como guarda Prisma).
  IF NEW."terminalId" IS NOT NULL AND NEW."assignedAt" IS NULL THEN
    NEW."assignedAt" := now() AT TIME ZONE 'UTC';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF in_use AND (NEW."id" IS DISTINCT FROM OLD."id"
                   OR NEW."documentType" IS DISTINCT FROM OLD."documentType"
                   OR NEW."prefix" IS DISTINCT FROM OLD."prefix"
                   OR NEW."rangeFrom" IS DISTINCT FROM OLD."rangeFrom"
                   OR NEW."rangeTo" < OLD."rangeTo") THEN
      RAISE EXCEPTION 'El rango % ya está asignado o tiene documentos fiscales: no cambia id, tipo, prefijo ni inicio, ni baja su tope; ciérrelo (active = false) y use otra resolución u otro prefijo', OLD."id"
        USING ERRCODE = 'check_violation';
    END IF;
    -- Un UPDATE que repite los mismos números y la misma terminal (p. ej.
    -- cerrar mandando la fila completa) no se revisa contra solapes: así se
    -- puede cerrar uno de dos rangos que ya se solapaban antes de esta
    -- migración. Asignar la terminal sí se revisa: un rango libre que se
    -- solapa con otro no se entrega a una caja.
    IF NEW."terminalId" IS NOT DISTINCT FROM OLD."terminalId"
       AND NEW."documentType" IS NOT DISTINCT FROM OLD."documentType"
       AND NEW."prefix" IS NOT DISTINCT FROM OLD."prefix"
       AND NEW."rangeFrom" IS NOT DISTINCT FROM OLD."rangeFrom"
       AND NEW."rangeTo" IS NOT DISTINCT FROM OLD."rangeTo" THEN
      RETURN NEW;
    END IF;
  END IF;

  IF NEW."rangeFrom" < 1 THEN
    RAISE EXCEPTION 'El rango % empieza en %: los números empiezan en 1', NEW."id", NEW."rangeFrom"
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."rangeFrom" > NEW."rangeTo" THEN
    RAISE EXCEPTION 'El rango % empieza en % y termina en %: está al revés', NEW."id", NEW."rangeFrom", NEW."rangeTo"
      USING ERRCODE = 'check_violation';
  END IF;

  PERFORM pg_advisory_xact_lock(727140002, hashtext(NEW."documentType"::text || ':' || upper(btrim(NEW."prefix"))));
  SELECT r."id", r."rangeFrom", r."rangeTo" INTO clash
  FROM "NumberingRange" r
  WHERE r."id" <> NEW."id"
    AND r."documentType" = NEW."documentType"
    AND upper(btrim(r."prefix")) = upper(btrim(NEW."prefix"))
    AND r."rangeFrom" <= NEW."rangeTo"
    AND NEW."rangeFrom" <= r."rangeTo"
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'El rango % (% a %) se solapa con % (% a %) del mismo tipo y prefijo %: use otra resolución u otro prefijo', NEW."id", NEW."rangeFrom", NEW."rangeTo", clash."id", clash."rangeFrom", clash."rangeTo", NEW."prefix"
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "NumberingRange_fixed"
  BEFORE INSERT OR DELETE OR UPDATE OF "id", "terminalId", "assignedAt", "documentType", "prefix", "rangeFrom", "rangeTo" ON "NumberingRange"
  FOR EACH ROW EXECUTE FUNCTION numbering_range_fixed();

-- La terminal de un rango no se borra. El DROP toma un bloqueo exclusivo de
-- NumberingRange hasta el final de la migración (el push de ventas, que lee
-- el rango, espera unos milisegundos: la tabla es pequeña). Ninguna fila
-- viola la llave: todas apuntan a una terminal que existe o son NULL.
ALTER TABLE "NumberingRange" DROP CONSTRAINT "NumberingRange_terminalId_fkey";
ALTER TABLE "NumberingRange" ADD CONSTRAINT "NumberingRange_terminalId_fkey" FOREIGN KEY ("terminalId") REFERENCES "Terminal"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
