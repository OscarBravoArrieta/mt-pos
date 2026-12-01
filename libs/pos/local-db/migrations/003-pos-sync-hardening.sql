-- =============================================================================
--  Migración local 3 — Ajustes del sync y de la numeración (expand, regla 12)
--  Solo agrega columnas, índices y triggers: nada se renombra ni se borra.
-- =============================================================================

-- El worker no reenvía en cada lote lo que no va a cambiar solo:
--   needs_review = 1: CONFLICT o fila corrupta; espera revisión y no ocupa el
--                     lote (no frena a los eventos siguientes).
--   next_attempt_at:  FAILED con espera creciente antes del próximo intento.
ALTER TABLE outbox ADD COLUMN needs_review INTEGER NOT NULL DEFAULT 0;
ALTER TABLE outbox ADD COLUMN next_attempt_at TEXT;
CREATE INDEX IF NOT EXISTS ix_outbox_sendable
  ON outbox (needs_review, status, local_seq);

-- Inicio de vigencia del rango (NumberingRange.validFrom del servidor), en
-- AAAA-MM-DD hora Colombia, igual que valid_to. Nulo en filas anteriores.
ALTER TABLE numbering_cursor ADD COLUMN valid_from TEXT;

-- Regla 2: ventas, líneas y pagos son hechos inmutables. Se corrigen con una
-- devolución o una nota, nunca con UPDATE ni DELETE.
CREATE TRIGGER IF NOT EXISTS sale_no_update BEFORE UPDATE ON sale
BEGIN SELECT RAISE(ABORT, 'Hecho inmutable: sale no se modifica (regla 2)'); END;
CREATE TRIGGER IF NOT EXISTS sale_no_delete BEFORE DELETE ON sale
BEGIN SELECT RAISE(ABORT, 'Hecho inmutable: sale no se borra (regla 2)'); END;
CREATE TRIGGER IF NOT EXISTS sale_line_no_update BEFORE UPDATE ON sale_line
BEGIN SELECT RAISE(ABORT, 'Hecho inmutable: sale_line no se modifica (regla 2)'); END;
CREATE TRIGGER IF NOT EXISTS sale_line_no_delete BEFORE DELETE ON sale_line
BEGIN SELECT RAISE(ABORT, 'Hecho inmutable: sale_line no se borra (regla 2)'); END;
CREATE TRIGGER IF NOT EXISTS sale_payment_no_update BEFORE UPDATE ON sale_payment
BEGIN SELECT RAISE(ABORT, 'Hecho inmutable: sale_payment no se modifica (regla 2)'); END;
CREATE TRIGGER IF NOT EXISTS sale_payment_no_delete BEFORE DELETE ON sale_payment
BEGIN SELECT RAISE(ABORT, 'Hecho inmutable: sale_payment no se borra (regla 2)'); END;
