-- =============================================================================
--  Bitácora de syncPull: impuestos (docs/arquitectura.md §2).
--  Escrita a mano: Prisma no expresa triggers. Solo agrega (regla 12).
--  Mismo esquema que 20261211150000_change_log_triggers: bloqueo por
--  sentencia antes de escribir y anotación por fila.
--
--  - TaxRate: global; la caja guarda todas las versiones de cada serie.
--  - Tax: lo que la caja copia de él viaja en cada tarifa.
--  - ProductTax: los impuestos del producto viajan en cada variante.
-- =============================================================================

CREATE FUNCTION change_log_tax_rate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM change_log_write('TaxRate', OLD."id"::text, 'DELETE', NULL);
  ELSE
    PERFORM change_log_write('TaxRate', NEW."id"::text, 'UPSERT', NULL);
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION change_log_tax() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "ChangeLog" ("entity", "entityId", "op", "branchId")
  SELECT 'TaxRate', r."id"::text, 'UPSERT', NULL
    FROM "TaxRate" r
   WHERE r."taxId" = NEW."id"
   ORDER BY r."id";
  RETURN NULL;
END $$;

CREATE FUNCTION change_log_product_tax() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "ChangeLog" ("entity", "entityId", "op", "branchId")
  SELECT 'ProductVariant', v."id"::text, 'UPSERT', NULL
    FROM "ProductVariant" v
   WHERE v."productId" IN (
           SELECT OLD."productId" WHERE TG_OP <> 'INSERT'
           UNION
           SELECT NEW."productId" WHERE TG_OP <> 'DELETE'
         )
   ORDER BY v."id";
  RETURN NULL;
END $$;

CREATE TRIGGER "TaxRate_change_log_lock" BEFORE INSERT OR UPDATE OR DELETE ON "TaxRate"
  FOR EACH STATEMENT EXECUTE FUNCTION change_log_lock();
CREATE TRIGGER "Tax_change_log_lock" BEFORE UPDATE ON "Tax"
  FOR EACH STATEMENT EXECUTE FUNCTION change_log_lock();
CREATE TRIGGER "ProductTax_change_log_lock" BEFORE INSERT OR UPDATE OR DELETE ON "ProductTax"
  FOR EACH STATEMENT EXECUTE FUNCTION change_log_lock();

CREATE TRIGGER "TaxRate_change_log" AFTER INSERT OR DELETE ON "TaxRate"
  FOR EACH ROW EXECUTE FUNCTION change_log_tax_rate();
CREATE TRIGGER "TaxRate_change_log_update" AFTER UPDATE ON "TaxRate"
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION change_log_tax_rate();

CREATE TRIGGER "Tax_change_log_update" AFTER UPDATE ON "Tax"
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION change_log_tax();

CREATE TRIGGER "ProductTax_change_log" AFTER INSERT OR DELETE ON "ProductTax"
  FOR EACH ROW EXECUTE FUNCTION change_log_product_tax();
CREATE TRIGGER "ProductTax_change_log_update" AFTER UPDATE ON "ProductTax"
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION change_log_product_tax();

-- Relleno: las tarifas existentes, y de nuevo las variantes con impuestos,
-- para que las cajas ya enroladas reciban sus impuestos. Toma el mismo
-- bloqueo que los triggers: si no, un cambio que confirme antes que esta
-- migración tendría una versión mayor, y una caja que lo reciba se saltaría
-- las versiones del relleno al confirmarse después.
SELECT pg_advisory_xact_lock(727140001);
INSERT INTO "ChangeLog" ("entity", "entityId", "op", "branchId")
SELECT 'TaxRate', "id"::text, 'UPSERT', NULL FROM "TaxRate" ORDER BY "id";
INSERT INTO "ChangeLog" ("entity", "entityId", "op", "branchId")
SELECT 'ProductVariant', v."id"::text, 'UPSERT', NULL
  FROM "ProductVariant" v
 WHERE EXISTS (SELECT 1 FROM "ProductTax" pt WHERE pt."productId" = v."productId")
 ORDER BY v."id";
