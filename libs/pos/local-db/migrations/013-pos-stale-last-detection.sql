-- =============================================================================
--  Migración local 13 — Última detección de base vieja (expand, regla 12).
--  Solo agrega una columna.
--  docs/specs/protocolo-sync.md, «Base restaurada» (desbloqueo por soporte).
-- =============================================================================

-- `stale_since` guarda la PRIMERA detección y no cambia. El desbloqueo por
-- soporte (`staleClearedAt`) se compara con la ÚLTIMA: una detección posterior
-- al desbloqueo nunca se borra, aunque la primera sea anterior. NULL en una
-- base marcada antes de esta migración: se usa `stale_since`.
ALTER TABLE sync_state ADD COLUMN stale_last_at TEXT;        -- hora del servidor de la última detección
