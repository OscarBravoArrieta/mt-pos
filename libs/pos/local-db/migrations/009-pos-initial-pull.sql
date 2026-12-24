-- =============================================================================
--  Migración local 9 — Primera descarga completa (expand, regla 12).
--  Solo agrega una columna: nada se renombra ni se borra.
--  docs/specs/protocolo-sync.md, «Primera descarga».
-- =============================================================================

-- Hora del servidor en que la caja terminó su primera descarga completa de
-- syncPull (la página sin `hasMore`, ya enrolada). Hasta entonces la caja no
-- vende: le pueden faltar productos, medios de pago o su rango DIAN. Se fija
-- una sola vez; las recargas desde 0 que pide el servidor no la borran.
--
-- Una migración local que pida recargar desde 0 porque a la caja le faltan
-- datos para vender bien (como la 5 con los impuestos) debe borrarla en la
-- misma migración: SET last_pulled_version = 0, initial_pull_at = NULL.
ALTER TABLE sync_state ADD COLUMN initial_pull_at TEXT;

-- Una caja ya enrolada vendía antes de esta versión: se da por descargada,
-- para que la actualización no la deje sin vender mientras no haya red.
--
-- Salvo si le faltan los impuestos: una caja que salta desde antes de la 5
-- llega aquí con la recarga desde 0 pendiente y sin tarifas, y vendería todo
-- como excluido (sin IVA en el documento fiscal). Esa no vende hasta completar
-- la recarga, aunque no haya red.
--
-- La 6 y la 7 también piden recargar desde 0 (last_pulled_version = 0), pero
-- no por impuestos: una caja que venía de la 5 o la 6 ya los tenía y vendía.
-- Por eso no basta mirar last_pulled_version: se mira si hay tarifas. TaxRate
-- es global, así que toda caja que recibió los impuestos tiene filas en
-- tax_rate; una que viene de la 4 o antes la tiene vacía (la crea la 5).
-- Una caja de la 5 que se actualizó a mitad de esa recarga, con tarifas pero
-- sin todas sus variant_tax, queda como antes de esta versión: ya vendía así.
-- Un comercio sin ninguna tarifa configurada no se distingue de una caja sin
-- impuestos: queda bloqueado hasta completar la recarga, como antes.
--
-- No se distingue de una que se actualizó a mitad de su primera descarga:
-- esa queda como antes de esta versión (sin rango, la venta falla con
-- NO_NUMBERING_RANGE; sin un producto, con UNKNOWN_VARIANT). Se prefiere eso
-- a bloquear sin red a cajas que ya vendían. Mirar si hay ventas tampoco
-- sirve: bloquearía a una caja enrolada que aún no ha vendido.
UPDATE sync_state
   SET initial_pull_at = COALESCE(last_sync_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
 WHERE (last_pulled_version > 0 OR EXISTS (SELECT 1 FROM tax_rate))
   AND EXISTS (SELECT 1 FROM terminal_config WHERE id = 1);
