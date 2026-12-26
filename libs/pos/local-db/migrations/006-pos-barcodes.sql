-- =============================================================================
--  Migración local 6 — Códigos de barras y etiquetas de báscula (expand,
--  regla 12). Solo agrega tablas: nada se renombra ni se borra.
-- =============================================================================

-- Códigos de barras que llegan por syncPull. Dato maestro: lo borrado queda
-- inactivo. `pack_quantity` es lo que vende un escaneo (Decimal(18,4) como
-- texto). En SCALE_PLU, `code` es el PLU de la báscula y `plu` su número sin
-- ceros a la izquierda, para leer la etiqueta.
CREATE TABLE IF NOT EXISTS barcode (
  id            TEXT PRIMARY KEY,
  variant_id    TEXT NOT NULL,
  code          TEXT NOT NULL UNIQUE,
  kind          TEXT NOT NULL,              -- EAN13, EAN8, UPC, INTERNAL, SCALE_PLU
  pack_quantity TEXT NOT NULL DEFAULT '1',
  plu           INTEGER,
  active        INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS ix_barcode_plu ON barcode (plu) WHERE plu IS NOT NULL;

-- Formatos de la etiqueta de báscula de la sucursal. Sin filas, la caja usa
-- el formato por defecto (DEFAULT_SCALE_LABEL_FORMAT de libs/shared/domain).
CREATE TABLE IF NOT EXISTS scale_label_format (
  id           TEXT PRIMARY KEY,
  prefix       TEXT NOT NULL,
  plu_length   INTEGER NOT NULL,
  value_length INTEGER NOT NULL,
  value_kind   TEXT NOT NULL,               -- WEIGHT (gramos) o PRICE (pesos)
  active       INTEGER NOT NULL DEFAULT 1
);

-- Una caja que hizo pull con una versión anterior de la app ignoró los
-- códigos y avanzó su versión. Se vuelve a pedir todo desde 0, como en la
-- migración 5: aplicar el pull es idempotente y nunca mueve next_number.
UPDATE sync_state SET last_pulled_version = 0;
