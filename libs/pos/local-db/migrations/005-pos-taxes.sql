-- =============================================================================
--  Migración local 5 — Impuestos en la caja (expand, regla 12)
--  Solo agrega tablas y triggers: nada se renombra ni se borra.
-- =============================================================================

-- Tarifas que llegan por syncPull, con todas sus versiones en el tiempo
-- (regla 10: impuestos como datos). La venta elige la vigente en su fecha.
-- Decimales como texto; vigencias como instantes ISO 8601.
CREATE TABLE IF NOT EXISTS tax_rate (
  id              TEXT PRIMARY KEY,
  tax_id          TEXT NOT NULL,
  tax_code        TEXT NOT NULL,              -- IVA, INC, INC_BOLSA...
  kind            TEXT NOT NULL,              -- VAT, CONSUMPTION...
  dian_tax_code   TEXT NOT NULL,
  name            TEXT NOT NULL,
  calculation     TEXT NOT NULL,              -- PERCENT o PER_UNIT
  rate            TEXT,                       -- Decimal(9,4)
  amount_per_unit TEXT,                       -- Decimal(18,4)
  unit_basis      TEXT,
  series_code     TEXT,
  valid_from      TEXT NOT NULL,
  valid_to        TEXT,
  active          INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS ix_tax_rate_series ON tax_rate (tax_id, series_code);

-- Impuestos asignados a cada variante (copia de ProductTax de su producto).
-- Es dato maestro: el pull la reemplaza entera para la variante.
CREATE TABLE IF NOT EXISTS variant_tax (
  variant_id TEXT NOT NULL,
  tax_id     TEXT NOT NULL,
  rate_id    TEXT NOT NULL,
  PRIMARY KEY (variant_id, tax_id)
);

-- Impuesto aplicado a una línea de venta: copia de la tarifa al vender
-- (regla 10), igual a SaleLineTax del servidor. Hecho inmutable (regla 2).
CREATE TABLE IF NOT EXISTS sale_line_tax (
  id              TEXT PRIMARY KEY,
  sale_line_id    TEXT NOT NULL REFERENCES sale_line(id),
  tax_id          TEXT NOT NULL,
  tax_code        TEXT NOT NULL,
  -- Clase y código DIAN del tributo al vender: el documento fiscal se arma
  -- con esta copia, no con el Tax de hoy.
  kind            TEXT NOT NULL,
  dian_tax_code   TEXT,
  rate_id         TEXT NOT NULL,
  calculation     TEXT NOT NULL,
  rate            TEXT,
  amount_per_unit TEXT,
  base            TEXT NOT NULL,
  taxable_units   TEXT,
  amount          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_sale_line_tax_line ON sale_line_tax (sale_line_id);

CREATE TRIGGER IF NOT EXISTS sale_line_tax_no_update BEFORE UPDATE ON sale_line_tax
BEGIN SELECT RAISE(ABORT, 'Hecho inmutable: sale_line_tax no se modifica (regla 2)'); END;
CREATE TRIGGER IF NOT EXISTS sale_line_tax_no_delete BEFORE DELETE ON sale_line_tax
BEGIN SELECT RAISE(ABORT, 'Hecho inmutable: sale_line_tax no se borra (regla 2)'); END;

-- Una caja que ya hizo pull con una versión anterior de la app ignoró las
-- tarifas y los impuestos de las variantes, y avanzó su versión. Se vuelve a
-- pedir todo desde 0: aplicar el pull es idempotente y nunca mueve
-- next_number (regla 6). Sin esto, la caja vendería todo como excluido.
UPDATE sync_state SET last_pulled_version = 0;
