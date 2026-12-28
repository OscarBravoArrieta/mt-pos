-- =============================================================================
--  Migración local 14 — Cola de impresión con reintentos (expand, regla 12).
--  Solo agrega columnas a print_job, que ninguna versión anterior usaba.
--  docs/specs/hardware.md §4.
-- =============================================================================

-- `payload` guarda los bytes ESC/POS en hexadecimal (TEXT): el puerto
-- LocalDatabase no pasa BLOB, y el puente de Android tampoco lo hace bien.
-- `last_error` queda sin uso: el detalle trae direcciones y va al registro.
ALTER TABLE print_job ADD COLUMN next_attempt_at TEXT; -- espera entre intentos; NULL = ya
-- Se fija antes de enviar y se borra al saber el resultado. Un trabajo PENDING
-- que la tiene cuando nadie lo está enviando quedó a medias (la caja se cerró):
-- pudo haber salido y no se repite solo.
ALTER TABLE print_job ADD COLUMN sending_at TEXT;
-- PrinterErrorKind del último intento. FAILED con 'uncertain' = por revisar.
ALTER TABLE print_job ADD COLUMN last_error_kind TEXT;
