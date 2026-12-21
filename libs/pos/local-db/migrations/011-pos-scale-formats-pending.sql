-- =============================================================================
--  Migración local 11 — Formatos de báscula pendientes tras cambiar de
--  sucursal (expand, regla 12). Solo agrega una columna.
--  docs/arquitectura.md §3, «Etiquetas de báscula».
-- =============================================================================

-- Hora del servidor en que la terminal cambió de sucursal. La caja borró los
-- formatos de la sucursal anterior y pide el pull desde 0; hasta que esa
-- recarga termina (la página sin `hasMore`), no lee etiquetas de báscula: sin
-- filas usaría el formato por defecto (peso en gramos), y una etiqueta de
-- precio de la sucursal nueva se leería como peso. Los códigos registrados
-- siguen funcionando. NULL = sin recarga pendiente.
ALTER TABLE sync_state ADD COLUMN scale_formats_pending_since TEXT;

-- Una caja enrolada con una recarga desde 0 pendiente pudo actualizarse en
-- medio de una recarga por cambio de sucursal (ya borró los formatos de la
-- anterior). No se distingue de otra recarga, así que se marca toda caja
-- enrolada con last_pulled_version = 0: solo deja de leer etiquetas hasta
-- terminar la recarga, que borra la marca. Sigue vendiendo con códigos.
UPDATE sync_state
   SET scale_formats_pending_since = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
 WHERE last_pulled_version = 0
   AND EXISTS (SELECT 1 FROM terminal_config WHERE id = 1);
