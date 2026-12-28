-- =============================================================================
--  Migración local 16 — Datos de la cola para el cajero (expand, regla 12).
--  Solo agrega columnas a print_job. docs/specs/hardware.md §4.
-- =============================================================================

-- Número del tiquete, para reconocerlo en pantalla. Sin datos del comprador.
ALTER TABLE print_job ADD COLUMN label TEXT;
-- Última vez que el cajero pidió imprimirlo otra vez; NULL = nunca. De aquí
-- cuentan los 10 minutos de reintentos: created_at conserva la hora original.
ALTER TABLE print_job ADD COLUMN requested_at TEXT;
