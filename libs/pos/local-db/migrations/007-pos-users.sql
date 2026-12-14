-- =============================================================================
--  Migración local 7 — Usuarios con PIN y roles (expand, regla 12).
--  Solo agrega tablas: nada se renombra ni se borra.
--  docs/arquitectura.md §5, «Usuarios con PIN en la caja».
-- =============================================================================

-- Personas que llegan por syncPull. Dato maestro: lo borrado queda inactivo
-- (hay ventas que lo referencian como cajero). `pin_hash` es el hash scrypt
-- del PIN; nulo = no puede entrar a la caja.
CREATE TABLE IF NOT EXISTS pos_user (
  id        TEXT PRIMARY KEY,
  name      TEXT NOT NULL,
  pin_hash  TEXT,
  active    INTEGER NOT NULL DEFAULT 1
);

-- Roles con sus reglas de CASL (JSON crudo de Role.rules).
CREATE TABLE IF NOT EXISTS pos_role (
  id      TEXT PRIMARY KEY,
  name    TEXT NOT NULL,
  rules   TEXT NOT NULL,
  active  INTEGER NOT NULL DEFAULT 1
);

-- Roles de cada usuario en la sucursal de la caja. El pull la reemplaza
-- entera para el usuario.
CREATE TABLE IF NOT EXISTS pos_user_role (
  user_id TEXT NOT NULL,
  role_id TEXT NOT NULL,
  PRIMARY KEY (user_id, role_id)
);

-- Intentos de PIN fallidos por usuario: 5 seguidos bloquean al usuario; el
-- bloqueo dura 5 minutos y se duplica con cada bloqueo nuevo. Un PIN
-- correcto reinicia la cuenta. No es un hecho: se actualiza en su lugar.
CREATE TABLE IF NOT EXISTS pin_attempt (
  user_id       TEXT PRIMARY KEY,
  failures      INTEGER NOT NULL DEFAULT 0,
  lockouts      INTEGER NOT NULL DEFAULT 0,
  locked_until  TEXT
);

-- Una caja que hizo pull con una versión anterior de la app ignoró los
-- usuarios y los roles. Se vuelve a pedir todo desde 0, como en las
-- migraciones 5 y 6.
UPDATE sync_state SET last_pulled_version = 0;
