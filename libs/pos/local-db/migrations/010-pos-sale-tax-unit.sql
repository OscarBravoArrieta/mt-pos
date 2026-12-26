-- =============================================================================
--  Migración local 10 — Unidad gravada en la copia del impuesto (expand,
--  regla 12). Solo agrega una columna: nada se renombra ni se borra.
-- =============================================================================

-- Copia completa de la tarifa aplicada (regla 10): con la unidad gravada
-- ("100ml" en un impuesto por unidad) el documento fiscal no depende del
-- TaxRate de hoy. Las ventas anteriores quedan con NULL. No pide recargar
-- datos: la unidad ya estaba en tax_rate.
ALTER TABLE sale_line_tax ADD COLUMN unit_basis TEXT;
