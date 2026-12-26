-- =============================================================================
--  Migración local 4 — Datos maestros por syncPull (expand, regla 12)
--  Solo agrega columnas: nada se renombra ni se borra.
-- =============================================================================

-- Un medio de pago que el servidor desactiva o borra queda inactivo en la
-- caja (nunca se borra: hay pagos que lo referencian).
ALTER TABLE payment_method ADD COLUMN active INTEGER NOT NULL DEFAULT 1;

-- Un rango que el servidor desactiva, o que pasa a otra terminal, deja de
-- usarse. Su consecutivo se conserva (regla 6).
ALTER TABLE numbering_cursor ADD COLUMN active INTEGER NOT NULL DEFAULT 1;
