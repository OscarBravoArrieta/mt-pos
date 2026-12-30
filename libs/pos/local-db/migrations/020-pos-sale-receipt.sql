-- =============================================================================
--  Migración local 20 — Tiquete del cobro y su reimpresión (expand, regla 12).
--  docs/specs/hardware.md §7.
-- =============================================================================

-- Copia de lo que imprime el tiquete, tal como era al vender: una reimpresión
-- no puede cambiar porque cambió el comercio o el cajero. Un dato que falta
-- queda en NULL y nunca impide vender. Las ventas anteriores no tienen fila.
CREATE TABLE IF NOT EXISTS sale_receipt (
  sale_id        TEXT PRIMARY KEY REFERENCES sale(id),
  -- Comercio y sucursal: NULL hasta que lleguen por syncPull (entrega 2).
  legal_name     TEXT,
  trade_name     TEXT,
  nit            TEXT,
  nit_dv         TEXT,
  branch_name    TEXT,
  branch_address TEXT,
  branch_phone   TEXT,
  cashier_name   TEXT
);

-- NULL en las ventas anteriores a esta migración.
ALTER TABLE sale_line ADD COLUMN price_includes_tax INTEGER;
ALTER TABLE sale_line_tax ADD COLUMN tax_name TEXT;
ALTER TABLE sale_payment ADD COLUMN method_name TEXT;
ALTER TABLE sale_payment ADD COLUMN method_allows_change INTEGER;

-- De qué venta es un trabajo de la cola. NULL: no es el tiquete de una venta.
ALTER TABLE print_job ADD COLUMN sale_id TEXT REFERENCES sale(id);
ALTER TABLE print_job ADD COLUMN requested_by TEXT;
ALTER TABLE print_job ADD COLUMN is_copy INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS ix_print_job_sale ON print_job (sale_id);

-- Tiquetes que salieron o pudieron salir. De aquí se sabe si el siguiente es
-- original o copia: print_job no sirve, porque se limpia y se puede descartar.
CREATE TABLE IF NOT EXISTS receipt_print (
  id           TEXT PRIMARY KEY,
  sale_id      TEXT NOT NULL REFERENCES sale(id),
  is_copy      INTEGER NOT NULL,
  -- PRINTED: entregado a la impresora. UNCERTAIN: no se sabe si salió.
  outcome      TEXT NOT NULL CHECK (outcome IN ('PRINTED', 'UNCERTAIN')),
  requested_by TEXT,
  recorded_at  TEXT NOT NULL             -- hora del dispositivo
);
CREATE INDEX IF NOT EXISTS ix_receipt_print_sale ON receipt_print (sale_id);

-- Hechos inmutables (regla 2).
CREATE TRIGGER IF NOT EXISTS sale_receipt_no_update BEFORE UPDATE ON sale_receipt
BEGIN SELECT RAISE(ABORT, 'Hecho inmutable: sale_receipt no se modifica (regla 2)'); END;
CREATE TRIGGER IF NOT EXISTS sale_receipt_no_delete BEFORE DELETE ON sale_receipt
BEGIN SELECT RAISE(ABORT, 'Hecho inmutable: sale_receipt no se borra (regla 2)'); END;
CREATE TRIGGER IF NOT EXISTS receipt_print_no_update BEFORE UPDATE ON receipt_print
BEGIN SELECT RAISE(ABORT, 'Hecho inmutable: receipt_print no se modifica (regla 2)'); END;
CREATE TRIGGER IF NOT EXISTS receipt_print_no_delete BEFORE DELETE ON receipt_print
BEGIN SELECT RAISE(ABORT, 'Hecho inmutable: receipt_print no se borra (regla 2)'); END;
