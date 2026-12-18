-- =============================================================================
--  Migración local 9 — Primera descarga completa (expand, regla 12).
--  Solo agrega una columna: nada se renombra ni se borra.
--  docs/arquitectura.md §2, «Primera descarga».
-- =============================================================================

-- Hora del servidor en que la caja terminó su primera descarga completa de
-- syncPull (la página sin `hasMore`, ya enrolada). Hasta entonces la caja no
-- vende: le pueden faltar productos, medios de pago o su rango DIAN. Se fija
-- una sola vez; las recargas desde 0 posteriores no la borran.
ALTER TABLE sync_state ADD COLUMN initial_pull_at TEXT;

-- Una caja ya enrolada vendía antes de esta versión: se da por descargada,
-- para que la actualización no la deje sin vender mientras no haya red.
-- No se distingue de una que se actualizó a mitad de su primera descarga:
-- esa queda como antes de esta versión (sin rango, la venta falla con
-- NO_NUMBERING_RANGE; sin un producto, con UNKNOWN_VARIANT). Se prefiere eso
-- a bloquear sin red a cajas que ya vendían. Mirar si hay ventas tampoco
-- sirve: bloquearía a una caja enrolada que aún no ha vendido.
UPDATE sync_state
   SET initial_pull_at = COALESCE(last_sync_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
 WHERE EXISTS (SELECT 1 FROM terminal_config WHERE id = 1);
