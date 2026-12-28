-- =============================================================================
--  Migración local 15 — Impresoras de la caja (expand, regla 12). Solo agrega
--  una tabla.
--  docs/specs/hardware.md §5.
-- =============================================================================

-- La configuración es de este equipo y de su red: no viaja por sync. Los
-- valores los valida `PrinterStore` (libs/pos/hardware); aquí no hay CHECK de
-- conexión ni de perfil, porque ampliarlo obligaría a reconstruir la tabla.
CREATE TABLE IF NOT EXISTS printer (
  id              TEXT PRIMARY KEY,
  name            TEXT    NOT NULL,
  profile_id      TEXT    NOT NULL,           -- PrinterProfile.id
  connection_kind TEXT    NOT NULL,           -- network | windows-spooler
  address         TEXT    NOT NULL,           -- IP o nombre de la impresora en Windows
  port            INTEGER,                    -- solo network
  is_receipt      INTEGER NOT NULL DEFAULT 0, -- la de tiquetes: máximo una
  opens_drawer    INTEGER NOT NULL DEFAULT 0, -- tiene el cajón conectado
  updated_by      TEXT,                       -- pos_user.id; NULL si se importó
  updated_at      TEXT    NOT NULL,
  -- Borrado lógico: con alguna fila, printers.json no se vuelve a importar.
  deleted_at      TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_printer_receipt ON printer (is_receipt) WHERE is_receipt = 1;
