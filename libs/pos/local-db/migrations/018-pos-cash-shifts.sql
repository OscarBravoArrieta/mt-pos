-- =============================================================================
--  Migración local 18 — Turnos de caja (expand, regla 12). docs/specs/turnos.md.
-- =============================================================================

-- Hora del servidor la primera vez que anunció la capacidad `cashShifts`.
-- NULL: la caja aún no maneja turnos y vende como antes. No se borra: un
-- backend revertido no desactiva los turnos.
ALTER TABLE sync_state ADD COLUMN cash_shifts_since TEXT;

CREATE TABLE IF NOT EXISTS cash_shift (
  id             TEXT PRIMARY KEY,       -- UUIDv7 de la caja (regla 3)
  opened_by      TEXT NOT NULL,          -- dueño del turno
  opened_at      TEXT NOT NULL,          -- hora del dispositivo
  opening_cash   TEXT NOT NULL,          -- base, Decimal(18,2) como texto
  cash_method_id TEXT,                   -- medio de pago al que se suma la base
  closed_by      TEXT,
  closed_at      TEXT,                   -- NULL: turno abierto
  notes          TEXT
);

-- Un solo turno abierto por caja.
CREATE UNIQUE INDEX IF NOT EXISTS ux_cash_shift_open
  ON cash_shift (closed_at IS NULL) WHERE closed_at IS NULL;

-- Arqueo al cerrar, uno por medio de pago.
CREATE TABLE IF NOT EXISTS cash_shift_count (
  id                TEXT PRIMARY KEY,
  shift_id          TEXT NOT NULL REFERENCES cash_shift(id),
  payment_method_id TEXT NOT NULL,
  expected          TEXT NOT NULL,
  counted           TEXT NOT NULL,
  difference        TEXT NOT NULL,       -- contado - esperado
  denominations     TEXT,                -- JSON, solo efectivo
  UNIQUE (shift_id, payment_method_id)
);

-- Regla 2: lo único que cambia en un turno es que se cierra, una vez.
CREATE TRIGGER IF NOT EXISTS cash_shift_only_close BEFORE UPDATE ON cash_shift
WHEN OLD.closed_at IS NOT NULL OR NEW.closed_at IS NULL
  OR NEW.id IS NOT OLD.id OR NEW.opened_by IS NOT OLD.opened_by
  OR NEW.opened_at IS NOT OLD.opened_at
  OR NEW.opening_cash IS NOT OLD.opening_cash
  OR NEW.cash_method_id IS NOT OLD.cash_method_id
BEGIN SELECT RAISE(ABORT, 'Hecho inmutable: un turno solo se cierra (regla 2)'); END;
CREATE TRIGGER IF NOT EXISTS cash_shift_no_delete BEFORE DELETE ON cash_shift
BEGIN SELECT RAISE(ABORT, 'Hecho inmutable: cash_shift no se borra (regla 2)'); END;
CREATE TRIGGER IF NOT EXISTS cash_shift_count_no_update BEFORE UPDATE ON cash_shift_count
BEGIN SELECT RAISE(ABORT, 'Hecho inmutable: cash_shift_count no se modifica (regla 2)'); END;
CREATE TRIGGER IF NOT EXISTS cash_shift_count_no_delete BEFORE DELETE ON cash_shift_count
BEGIN SELECT RAISE(ABORT, 'Hecho inmutable: cash_shift_count no se borra (regla 2)'); END;

-- Turno en que ocurrieron. NULL en lo anterior a esta migración y en las cajas
-- que aún no manejan turnos.
ALTER TABLE sale ADD COLUMN shift_id TEXT REFERENCES cash_shift(id);
ALTER TABLE drawer_opening ADD COLUMN shift_id TEXT REFERENCES cash_shift(id);
CREATE INDEX IF NOT EXISTS ix_sale_shift ON sale (shift_id);
-- El arqueo busca los pagos de cada venta del turno.
CREATE INDEX IF NOT EXISTS ix_sale_payment_sale ON sale_payment (sale_id);
