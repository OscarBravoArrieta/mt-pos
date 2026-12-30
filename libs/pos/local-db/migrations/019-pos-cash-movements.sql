-- =============================================================================
--  Migración local 19 — Entradas y salidas de efectivo (expand, regla 12).
--  docs/specs/turnos.md §3.
-- =============================================================================

-- Hechos inmutables (regla 2): un error se corrige con el movimiento contrario.
CREATE TABLE IF NOT EXISTS cash_movement (
  id          TEXT PRIMARY KEY,          -- UUIDv7 de la caja (regla 3)
  shift_id    TEXT NOT NULL REFERENCES cash_shift(id),
  user_id     TEXT NOT NULL,             -- quien puso su PIN
  type        TEXT NOT NULL CHECK (type IN ('CASH_IN', 'CASH_OUT')),
  amount      TEXT NOT NULL,             -- Decimal(18,2) como texto, > 0
  reason      TEXT NOT NULL,             -- CashMovementReason de shared-contracts
  note        TEXT,
  occurred_at TEXT NOT NULL              -- hora del dispositivo
);
CREATE INDEX IF NOT EXISTS ix_cash_movement_shift ON cash_movement (shift_id);

CREATE TRIGGER IF NOT EXISTS cash_movement_no_update BEFORE UPDATE ON cash_movement
BEGIN SELECT RAISE(ABORT, 'Hecho inmutable: cash_movement no se modifica (regla 2)'); END;
CREATE TRIGGER IF NOT EXISTS cash_movement_no_delete BEFORE DELETE ON cash_movement
BEGIN SELECT RAISE(ABORT, 'Hecho inmutable: cash_movement no se borra (regla 2)'); END;
