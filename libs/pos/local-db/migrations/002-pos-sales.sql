-- =============================================================================
--  Migración local 2 — Venta en la caja (prueba de concepto offline)
--
--  Tablas MÍNIMAS escritas a mano para la prueba de concepto (decidido el
--  1 dic 2026). Según local-sync.sql, la copia local de las tablas del tenant
--  debe generarse desde schema.prisma; ese generador queda pendiente y
--  reemplazará estas tablas cuando el modelo local crezca.
--
--  Reglas: dinero, cantidades y tarifas como TEXT (nunca REAL); ids UUID como
--  TEXT; fechas ISO 8601 como TEXT. Ventas, líneas y pagos son hechos
--  inmutables (regla 2): no se actualizan ni se borran.
-- =============================================================================

-- Configuración de esta terminal (una fila), la entrega el enrolamiento.
CREATE TABLE IF NOT EXISTS terminal_config (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  terminal_id  TEXT NOT NULL,
  branch_id    TEXT NOT NULL,
  warehouse_id TEXT NOT NULL
);

-- Copia local del catálogo que la caja puede vender (llega por syncPull).
CREATE TABLE IF NOT EXISTS catalog_variant (
  id                 TEXT PRIMARY KEY,
  sku                TEXT NOT NULL UNIQUE,
  name               TEXT NOT NULL,
  price              TEXT NOT NULL,            -- Decimal(18,2) como texto
  price_includes_tax INTEGER NOT NULL DEFAULT 1,
  active             INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS payment_method (
  id            TEXT PRIMARY KEY,
  code          TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  type          TEXT NOT NULL,                 -- CASH, CARD, TRANSFER, WALLET...
  allows_change INTEGER NOT NULL DEFAULT 0
);

-- Venta cerrada en esta caja. Se escribe en la misma transacción que su
-- evento SaleCompleted del outbox (regla 4) y que el consecutivo (regla 6).
CREATE TABLE IF NOT EXISTS sale (
  id                 TEXT PRIMARY KEY,         -- UUIDv7 de la caja (regla 3)
  cashier_id         TEXT NOT NULL,
  subtotal           TEXT NOT NULL,
  tax_total          TEXT NOT NULL,
  total              TEXT NOT NULL,
  document_type      TEXT NOT NULL,
  document_prefix    TEXT NOT NULL,
  document_number    INTEGER NOT NULL,
  numbering_range_id TEXT NOT NULL,
  is_contingency     INTEGER NOT NULL,
  occurred_at        TEXT NOT NULL,            -- ISO 8601, hora del dispositivo
  outbox_event_id    TEXT NOT NULL UNIQUE,
  UNIQUE (document_type, document_prefix, document_number)
);

CREATE TABLE IF NOT EXISTS sale_line (
  id          TEXT PRIMARY KEY,
  sale_id     TEXT NOT NULL REFERENCES sale(id),
  line_number INTEGER NOT NULL,
  variant_id  TEXT NOT NULL,
  description TEXT NOT NULL,
  quantity    TEXT NOT NULL,                   -- Decimal(18,4) como texto
  unit_price  TEXT NOT NULL,
  subtotal    TEXT NOT NULL,
  tax_total   TEXT NOT NULL,
  total       TEXT NOT NULL,
  UNIQUE (sale_id, line_number)
);

CREATE TABLE IF NOT EXISTS sale_payment (
  id                TEXT PRIMARY KEY,
  sale_id           TEXT NOT NULL REFERENCES sale(id),
  payment_method_id TEXT NOT NULL,
  amount            TEXT NOT NULL,
  tendered          TEXT,
  change            TEXT
);
