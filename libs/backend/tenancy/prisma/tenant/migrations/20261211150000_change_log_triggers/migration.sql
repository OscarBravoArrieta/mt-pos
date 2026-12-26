-- =============================================================================
--  Bitácora de datos maestros para syncPull (docs/arquitectura.md §2).
--  Escrita a mano: Prisma no expresa triggers. Solo agrega (regla 12).
--
--  Cada cambio de lo que la caja copia (terminal, variantes, medios de pago,
--  rangos DIAN) deja una fila en "ChangeLog" en la misma transacción. Las
--  cajas piden los cambios por versión.
--
--  Orden de commit: una transacción que todavía no termina podría tener una
--  versión menor que otra ya confirmada, y la caja, al avanzar su cursor, se
--  la saltaría para siempre. Por eso quien escribe en la bitácora toma antes
--  un bloqueo de transacción (pg_advisory_xact_lock): las escrituras de datos
--  maestros de un tenant van en fila, y las versiones se ven en orden. Se toma
--  por sentencia y ANTES de tocar filas, para no cruzarse con bloqueos de fila.
--  Los datos maestros cambian poco (app-admin); las ventas no pasan por aquí.
-- =============================================================================

-- Clave fija del bloqueo de la bitácora (cualquier número; solo este uso).
CREATE FUNCTION change_log_lock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(727140001);
  RETURN NULL;
END $$;

CREATE FUNCTION change_log_write(
  p_entity TEXT, p_entity_id TEXT, p_op "ChangeOp", p_branch UUID
) RETURNS void LANGUAGE sql AS $$
  INSERT INTO "ChangeLog" ("entity", "entityId", "op", "branchId")
  VALUES (p_entity, p_entity_id, p_op, p_branch);
$$;

-- Terminal: su sucursal filtra a quién le llega.
CREATE FUNCTION change_log_terminal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM change_log_write('Terminal', OLD."id"::text, 'DELETE', OLD."branchId");
  ELSE
    PERFORM change_log_write('Terminal', NEW."id"::text, 'UPSERT', NEW."branchId");
  END IF;
  RETURN NULL;
END $$;

-- Variante: global (todas las sucursales venden el mismo catálogo en el MVP).
CREATE FUNCTION change_log_variant() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM change_log_write('ProductVariant', OLD."id"::text, 'DELETE', NULL);
  ELSE
    PERFORM change_log_write('ProductVariant', NEW."id"::text, 'UPSERT', NULL);
  END IF;
  RETURN NULL;
END $$;

-- Producto: lo que la caja ve de él (activo, vendible, precio con impuesto)
-- viaja en cada variante, así que el cambio se anota en sus variantes.
CREATE FUNCTION change_log_product() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "ChangeLog" ("entity", "entityId", "op", "branchId")
  SELECT 'ProductVariant', v."id"::text, 'UPSERT', NULL
    FROM "ProductVariant" v
   WHERE v."productId" = NEW."id"
   ORDER BY v."id";
  RETURN NULL;
END $$;

CREATE FUNCTION change_log_payment_method() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM change_log_write('PaymentMethod', OLD."id"::text, 'DELETE', NULL);
  ELSE
    PERFORM change_log_write('PaymentMethod', NEW."id"::text, 'UPSERT', NULL);
  END IF;
  RETURN NULL;
END $$;

-- Rango DIAN: lo ve la sucursal de su terminal; syncPull filtra por terminal.
CREATE FUNCTION change_log_numbering_range() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r "NumberingRange";
  branch UUID;
BEGIN
  IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
  SELECT t."branchId" INTO branch FROM "Terminal" t WHERE t."id" = r."terminalId";
  PERFORM change_log_write(
    'NumberingRange', r."id"::text,
    CASE WHEN TG_OP = 'DELETE' THEN 'DELETE'::"ChangeOp" ELSE 'UPSERT'::"ChangeOp" END,
    branch
  );
  RETURN NULL;
END $$;

-- Bloqueo por sentencia, antes de escribir.
CREATE TRIGGER "Terminal_change_log_lock" BEFORE INSERT OR UPDATE OR DELETE ON "Terminal"
  FOR EACH STATEMENT EXECUTE FUNCTION change_log_lock();
CREATE TRIGGER "Product_change_log_lock" BEFORE UPDATE ON "Product"
  FOR EACH STATEMENT EXECUTE FUNCTION change_log_lock();
CREATE TRIGGER "ProductVariant_change_log_lock" BEFORE INSERT OR UPDATE OR DELETE ON "ProductVariant"
  FOR EACH STATEMENT EXECUTE FUNCTION change_log_lock();
CREATE TRIGGER "PaymentMethod_change_log_lock" BEFORE INSERT OR UPDATE OR DELETE ON "PaymentMethod"
  FOR EACH STATEMENT EXECUTE FUNCTION change_log_lock();
CREATE TRIGGER "NumberingRange_change_log_lock" BEFORE INSERT OR UPDATE OR DELETE ON "NumberingRange"
  FOR EACH STATEMENT EXECUTE FUNCTION change_log_lock();

-- Anotación por fila. Un UPDATE que no cambia nada no se anota.
CREATE TRIGGER "Terminal_change_log" AFTER INSERT OR DELETE ON "Terminal"
  FOR EACH ROW EXECUTE FUNCTION change_log_terminal();
CREATE TRIGGER "Terminal_change_log_update" AFTER UPDATE ON "Terminal"
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION change_log_terminal();

CREATE TRIGGER "Product_change_log_update" AFTER UPDATE ON "Product"
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION change_log_product();

CREATE TRIGGER "ProductVariant_change_log" AFTER INSERT OR DELETE ON "ProductVariant"
  FOR EACH ROW EXECUTE FUNCTION change_log_variant();
CREATE TRIGGER "ProductVariant_change_log_update" AFTER UPDATE ON "ProductVariant"
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION change_log_variant();

CREATE TRIGGER "PaymentMethod_change_log" AFTER INSERT OR DELETE ON "PaymentMethod"
  FOR EACH ROW EXECUTE FUNCTION change_log_payment_method();
CREATE TRIGGER "PaymentMethod_change_log_update" AFTER UPDATE ON "PaymentMethod"
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION change_log_payment_method();

CREATE TRIGGER "NumberingRange_change_log" AFTER INSERT OR DELETE ON "NumberingRange"
  FOR EACH ROW EXECUTE FUNCTION change_log_numbering_range();
-- El consecutivo lo consume la caja (regla 6): mover solo "nextNumber" o
-- "updatedAt" en el servidor no es un cambio que la caja deba recibir.
CREATE TRIGGER "NumberingRange_change_log_update" AFTER UPDATE ON "NumberingRange"
  FOR EACH ROW WHEN (
    (OLD."terminalId", OLD."documentType", OLD."prefix", OLD."rangeFrom", OLD."rangeTo",
     OLD."validFrom", OLD."validTo", OLD."active")
    IS DISTINCT FROM
    (NEW."terminalId", NEW."documentType", NEW."prefix", NEW."rangeFrom", NEW."rangeTo",
     NEW."validFrom", NEW."validTo", NEW."active")
  ) EXECUTE FUNCTION change_log_numbering_range();

-- Relleno: lo que ya existe entra a la bitácora, para la carga inicial.
INSERT INTO "ChangeLog" ("entity", "entityId", "op", "branchId")
SELECT 'Terminal', "id"::text, 'UPSERT', "branchId" FROM "Terminal" ORDER BY "id";
INSERT INTO "ChangeLog" ("entity", "entityId", "op", "branchId")
SELECT 'PaymentMethod', "id"::text, 'UPSERT', NULL FROM "PaymentMethod" ORDER BY "id";
INSERT INTO "ChangeLog" ("entity", "entityId", "op", "branchId")
SELECT 'ProductVariant', "id"::text, 'UPSERT', NULL FROM "ProductVariant" ORDER BY "id";
INSERT INTO "ChangeLog" ("entity", "entityId", "op", "branchId")
SELECT 'NumberingRange', r."id"::text, 'UPSERT', t."branchId"
  FROM "NumberingRange" r LEFT JOIN "Terminal" t ON t."id" = r."terminalId"
 ORDER BY r."id";
