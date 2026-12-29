-- =============================================================================
--  Migración local 17 — Aperturas del cajón sin venta (expand, regla 12).
--  docs/specs/hardware.md §6.
-- =============================================================================

-- Hechos inmutables (regla 2): no se editan ni se borran. Se escriben antes de
-- enviar el pulso, junto con su evento DrawerOpened en el outbox (regla 4).
CREATE TABLE IF NOT EXISTS drawer_opening (
  id          TEXT PRIMARY KEY,          -- UUIDv7 de la caja (regla 3)
  user_id     TEXT NOT NULL,             -- quien puso su PIN
  printer_id  TEXT NOT NULL,             -- impresora que tiene el cajón
  reason      TEXT NOT NULL,             -- DrawerReason de shared-contracts
  note        TEXT,                      -- obligatoria con OTHER
  occurred_at TEXT NOT NULL              -- hora del dispositivo
);
