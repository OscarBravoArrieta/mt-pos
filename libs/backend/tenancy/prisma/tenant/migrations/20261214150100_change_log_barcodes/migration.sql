-- =============================================================================
--  Bitácora de syncPull: códigos de barras y formato de la etiqueta de báscula
--  (docs/arquitectura.md §2 y §3). Escrita a mano: Prisma no expresa
--  triggers. Solo agrega (regla 12). Mismo esquema que
--  20261211150000_change_log_triggers: bloqueo por sentencia antes de
--  escribir y anotación por fila.
--
--  - Barcode: global, como las variantes. Lo borrado llega inactivo.
--  - ScaleLabelFormat: de una sucursal. Si un formato cambia de sucursal se
--    anota también en la anterior, para que sus cajas lo desactiven.
-- =============================================================================

CREATE FUNCTION change_log_barcode() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM change_log_write('Barcode', OLD."id"::text, 'DELETE', NULL);
  ELSE
    PERFORM change_log_write('Barcode', NEW."id"::text, 'UPSERT', NULL);
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION change_log_scale_label_format() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM change_log_write('ScaleLabelFormat', OLD."id"::text, 'DELETE', OLD."branchId");
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."branchId" IS DISTINCT FROM NEW."branchId" THEN
    PERFORM change_log_write('ScaleLabelFormat', OLD."id"::text, 'UPSERT', OLD."branchId");
  END IF;
  PERFORM change_log_write('ScaleLabelFormat', NEW."id"::text, 'UPSERT', NEW."branchId");
  RETURN NULL;
END $$;

CREATE TRIGGER "Barcode_change_log_lock" BEFORE INSERT OR UPDATE OR DELETE ON "Barcode"
  FOR EACH STATEMENT EXECUTE FUNCTION change_log_lock();
CREATE TRIGGER "ScaleLabelFormat_change_log_lock" BEFORE INSERT OR UPDATE OR DELETE ON "ScaleLabelFormat"
  FOR EACH STATEMENT EXECUTE FUNCTION change_log_lock();

CREATE TRIGGER "Barcode_change_log" AFTER INSERT OR DELETE ON "Barcode"
  FOR EACH ROW EXECUTE FUNCTION change_log_barcode();
CREATE TRIGGER "Barcode_change_log_update" AFTER UPDATE ON "Barcode"
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION change_log_barcode();

CREATE TRIGGER "ScaleLabelFormat_change_log" AFTER INSERT OR DELETE ON "ScaleLabelFormat"
  FOR EACH ROW EXECUTE FUNCTION change_log_scale_label_format();
CREATE TRIGGER "ScaleLabelFormat_change_log_update" AFTER UPDATE ON "ScaleLabelFormat"
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION change_log_scale_label_format();

-- Relleno: los códigos que ya existen, para la carga inicial y para las cajas
-- ya enroladas. Toma el bloqueo de la bitácora antes (ver
-- 20261212150000_change_log_taxes). La tabla de formatos es nueva y vacía.
SELECT pg_advisory_xact_lock(727140001);
INSERT INTO "ChangeLog" ("entity", "entityId", "op", "branchId")
SELECT 'Barcode', "id"::text, 'UPSERT', NULL FROM "Barcode" ORDER BY "id";
