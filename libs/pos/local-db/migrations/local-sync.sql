-- =============================================================================
--  POS Especializado — Tablas locales de la caja (SQLite + SQLCipher)
--  libs/pos/local-db
--
--  La caja guarda además una copia parcial de las tablas del tenant
--  (catálogo, impuestos, clientes, rangos de numeración, turnos, ventas
--  recientes). Esas tablas se generan a partir de schema.prisma del tenant
--  para no mantener dos definiciones a mano. Aquí van solo las tablas propias
--  de la operación offline.
-- =============================================================================

-- Migración local 1. Las aplica runLocalMigrations (libs/pos/local-db), cada
-- una en su transacción. Los PRAGMA de conexión (journal_mode = WAL,
-- foreign_keys = ON, busy_timeout) los fija configureConnection al abrir la
-- base: WAL no se puede activar dentro de una transacción.

-- Cada cambio local se escribe aquí EN LA MISMA TRANSACCIÓN que el cambio
-- (appendToOutbox de libs/pos/sync). El worker de sync envía en orden de
-- local_seq con la mutación syncPush.
--
-- payload: el SOBRE completo del evento en JSON (SyncEventDraft), sin
-- local_seq. Para enviarlo se usa readOutboxEvent, que le une local_seq.
--
-- status y la respuesta del servidor (EventStatus en Prisma):
--   APPLIED  -> APPLIED  (se fija acked_at)
--   REJECTED -> REJECTED (queda para revisión; la venta no se borra)
--   FAILED   -> vuelve a PENDING con attempts + 1 y last_error (se reintenta)
--   CONFLICT -> vuelve a PENDING con last_error y needs_review = 1 (migración
--               3): sale del lote sin detener a los siguientes; se alerta
--   FAILED usa además next_attempt_at (migración 3) para esperar entre intentos.
--   sin respuesta (red caída a mitad del envío) -> queda en SENT.
-- El worker toma status IN ('PENDING','SENT') en orden de local_seq: lo que
-- quedó en SENT se reenvía y el servidor deduplica por event_id.
-- Ojo: cambiar el CHECK de status obliga a reconstruir la tabla. Si se
-- reconstruye después de purgar filas aplicadas, sqlite_sequence puede volver
-- a números ya usados (ver la skill nuevo-evento-sync). Por eso el mapeo se
-- resuelve en el worker, no en el CHECK.
CREATE TABLE IF NOT EXISTS outbox (
  local_seq        INTEGER PRIMARY KEY AUTOINCREMENT, -- orden estricto por dispositivo
  event_id         TEXT    NOT NULL UNIQUE,           -- UUIDv7, clave de idempotencia
  event_type       TEXT    NOT NULL,                  -- SaleCompleted, ShiftOpened, StockAdjusted...
  aggregate_type   TEXT    NOT NULL,                  -- Sale, CashShift, RestaurantOrder...
  aggregate_id     TEXT    NOT NULL,
  payload          TEXT    NOT NULL,                  -- JSON del evento completo
  protocol_version INTEGER NOT NULL,
  occurred_at      TEXT    NOT NULL,                  -- ISO 8601, hora del dispositivo
  status           TEXT    NOT NULL DEFAULT 'PENDING' -- PENDING | SENT | APPLIED | REJECTED
                   CHECK (status IN ('PENDING','SENT','APPLIED','REJECTED')),
  attempts         INTEGER NOT NULL DEFAULT 0,
  last_error       TEXT,
  sent_at          TEXT,
  acked_at         TEXT
);
CREATE INDEX IF NOT EXISTS ix_outbox_status ON outbox (status, local_seq);

-- Cursor de pull y estado general de la sincronización (una fila).
CREATE TABLE IF NOT EXISTS sync_state (
  id                  INTEGER PRIMARY KEY CHECK (id = 1),
  terminal_id         TEXT    NOT NULL,
  last_pulled_version INTEGER NOT NULL DEFAULT 0, -- ChangeLog.version del servidor
  last_full_reload_at TEXT,
  last_sync_at        TEXT,
  clock_skew_ms       INTEGER,                    -- reloj local - reloj servidor
  server_protocol_min INTEGER,                    -- si la app queda por debajo, se pide actualizar
  online              INTEGER NOT NULL DEFAULT 0
);

-- Consumo local de los rangos DIAN asignados a esta terminal.
-- La caja toma el siguiente número aquí, sin consultar al servidor.
CREATE TABLE IF NOT EXISTS numbering_cursor (
  numbering_range_id TEXT    PRIMARY KEY,
  document_type      TEXT    NOT NULL,
  prefix             TEXT    NOT NULL,
  range_to           INTEGER NOT NULL,
  next_number        INTEGER NOT NULL,
  valid_to           TEXT    NOT NULL
);

-- Contingencias abiertas en esta terminal (inicio y fin de la falta de red).
CREATE TABLE IF NOT EXISTS fiscal_incident (
  id         TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  ended_at   TEXT,
  reason     TEXT NOT NULL
);

-- Documentos fiscales emitidos localmente y su estado de transmisión,
-- para que el cajero vea qué falta y cuánto queda del plazo de 48 h.
CREATE TABLE IF NOT EXISTS fiscal_pending (
  fiscal_document_id TEXT PRIMARY KEY,
  sale_id            TEXT,
  unique_code        TEXT NOT NULL,             -- CUDE/CUFE calculado localmente
  is_contingency     INTEGER NOT NULL DEFAULT 0,
  incident_id        TEXT REFERENCES fiscal_incident(id),
  status             TEXT NOT NULL DEFAULT 'PENDING',
  transmit_deadline  TEXT,
  updated_at         TEXT NOT NULL
);

-- Cola de impresión con reintentos (tiquetes, comandas, reimpresiones).
CREATE TABLE IF NOT EXISTS print_job (
  id          TEXT PRIMARY KEY,
  printer_id  TEXT    NOT NULL,
  kind        TEXT    NOT NULL CHECK (kind IN ('RECEIPT','KITCHEN','LABEL','REPORT')),
  payload     BLOB    NOT NULL,                  -- bytes ESC/POS ya generados
  status      TEXT    NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PRINTED','FAILED')),
  attempts    INTEGER NOT NULL DEFAULT 0,
  last_error  TEXT,
  created_at  TEXT    NOT NULL,
  printed_at  TEXT
);
CREATE INDEX IF NOT EXISTS ix_print_job_status ON print_job (status, created_at);

-- Solo en la caja hub (restaurantes): dispositivos de la red local
-- conectados por WebSocket y el último evento que cada uno confirmó.
CREATE TABLE IF NOT EXISTS hub_peer (
  terminal_id      TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  kind             TEXT NOT NULL,               -- POS_MOBILE | KDS
  last_seen_at     TEXT,
  last_acked_seq   INTEGER NOT NULL DEFAULT 0
);

-- Eventos recibidos de otras terminales vía hub, ya aplicados localmente.
-- Evita aplicar dos veces el mismo evento si llega por LAN y luego por la nube.
CREATE TABLE IF NOT EXISTS applied_remote_event (
  event_id    TEXT PRIMARY KEY,
  terminal_id TEXT NOT NULL,
  applied_at  TEXT NOT NULL
);
