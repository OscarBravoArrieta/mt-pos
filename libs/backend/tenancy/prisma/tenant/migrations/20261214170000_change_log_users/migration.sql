-- =============================================================================
--  Bitácora de syncPull: usuarios con PIN y roles (docs/arquitectura.md §2 y
--  §5, «Usuarios con PIN en la caja»). Escrita a mano: Prisma no expresa
--  triggers. Solo agrega (regla 12). Mismo esquema que
--  20261211150000_change_log_triggers: bloqueo por sentencia antes de
--  escribir y anotación por fila.
--
--  - User: global. Viaja con el hash del PIN y los roles que aplican en la
--    sucursal de cada caja (syncPull los filtra por la terminal).
--  - UserRole: lo que viaja de él va en su usuario; se anota el usuario de
--    antes y el de después.
--  - Role: global, con sus reglas de CASL.
-- =============================================================================

CREATE FUNCTION change_log_user() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM change_log_write('User', OLD."id"::text, 'DELETE', NULL);
  ELSE
    PERFORM change_log_write('User', NEW."id"::text, 'UPSERT', NULL);
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION change_log_user_role() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "ChangeLog" ("entity", "entityId", "op", "branchId")
  SELECT 'User', u.id::text, 'UPSERT', NULL
    FROM (
      SELECT OLD."userId" AS id WHERE TG_OP <> 'INSERT'
      UNION
      SELECT NEW."userId" WHERE TG_OP <> 'DELETE'
    ) u
   ORDER BY u.id;
  RETURN NULL;
END $$;

CREATE FUNCTION change_log_role() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM change_log_write('Role', OLD."id"::text, 'DELETE', NULL);
  ELSE
    PERFORM change_log_write('Role', NEW."id"::text, 'UPSERT', NULL);
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER "User_change_log_lock" BEFORE INSERT OR UPDATE OR DELETE ON "User"
  FOR EACH STATEMENT EXECUTE FUNCTION change_log_lock();
CREATE TRIGGER "UserRole_change_log_lock" BEFORE INSERT OR UPDATE OR DELETE ON "UserRole"
  FOR EACH STATEMENT EXECUTE FUNCTION change_log_lock();
CREATE TRIGGER "Role_change_log_lock" BEFORE INSERT OR UPDATE OR DELETE ON "Role"
  FOR EACH STATEMENT EXECUTE FUNCTION change_log_lock();

-- Un UPDATE que solo mueve "updatedAt" (o nada) no se anota.
CREATE TRIGGER "User_change_log" AFTER INSERT OR DELETE ON "User"
  FOR EACH ROW EXECUTE FUNCTION change_log_user();
CREATE TRIGGER "User_change_log_update" AFTER UPDATE ON "User"
  FOR EACH ROW WHEN (
    (OLD."name", OLD."pinHash", OLD."active", OLD."deletedAt")
    IS DISTINCT FROM
    (NEW."name", NEW."pinHash", NEW."active", NEW."deletedAt")
  ) EXECUTE FUNCTION change_log_user();

CREATE TRIGGER "UserRole_change_log" AFTER INSERT OR DELETE ON "UserRole"
  FOR EACH ROW EXECUTE FUNCTION change_log_user_role();
CREATE TRIGGER "UserRole_change_log_update" AFTER UPDATE ON "UserRole"
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION change_log_user_role();

CREATE TRIGGER "Role_change_log" AFTER INSERT OR DELETE ON "Role"
  FOR EACH ROW EXECUTE FUNCTION change_log_role();
CREATE TRIGGER "Role_change_log_update" AFTER UPDATE ON "Role"
  FOR EACH ROW WHEN (
    (OLD."name", OLD."rules", OLD."deletedAt")
    IS DISTINCT FROM
    (NEW."name", NEW."rules", NEW."deletedAt")
  ) EXECUTE FUNCTION change_log_role();

-- Relleno: roles y usuarios existentes, para la carga inicial y para las
-- cajas ya enroladas. Toma el bloqueo de la bitácora antes (ver
-- 20261212150000_change_log_taxes).
SELECT pg_advisory_xact_lock(727140001);
INSERT INTO "ChangeLog" ("entity", "entityId", "op", "branchId")
SELECT 'Role', "id"::text, 'UPSERT', NULL FROM "Role" ORDER BY "id";
INSERT INTO "ChangeLog" ("entity", "entityId", "op", "branchId")
SELECT 'User', "id"::text, 'UPSERT', NULL FROM "User" ORDER BY "id";
