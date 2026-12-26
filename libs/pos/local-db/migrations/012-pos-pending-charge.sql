-- =============================================================================
--  Migración local 12 — Cobro iniciado (expand, regla 12). Solo agrega una
--  tabla.
--  docs/specs/dispositivos.md, «Ventas idempotentes».
-- =============================================================================

-- Cobro que la pantalla de venta empezó en ESTA base: se escribe en su propia
-- transacción antes de llamar a `completeSale`, y `completeSale` la borra en
-- la misma transacción en que cierra la venta.
-- Cada intento escribe un `attempt_id` nuevo, que la pantalla guarda con el
-- pedido. Al arrancar con un cobro en el aire:
--  - venta no está, fila con el mismo `attempt_id`: el último intento no
--    ocurrió en esta base y se reintenta;
--  - fila con otro `attempt_id`, o sin fila: la base no es la misma del último
--    intento (base nueva, caja re-enrolada, respaldo restaurado, aunque sea de
--    entre dos intentos) y el resultado es desconocido: la venta pudo quedar
--    en la base perdida y ya estar en el servidor.
-- Es contabilidad local de la pantalla: no es un hecho, no viaja por sync y
-- se puede borrar.
CREATE TABLE IF NOT EXISTS pending_charge (
  sale_id    TEXT PRIMARY KEY, -- el saleId que se va a cobrar
  attempt_id TEXT NOT NULL,    -- UUIDv7 del último intento de cobro
  started_at TEXT NOT NULL     -- ISO 8601, hora del dispositivo, último intento
);
