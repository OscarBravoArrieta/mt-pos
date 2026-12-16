-- =============================================================================
--  Migración local 8 — Base local restaurada o clonada (expand, regla 12).
--  Solo agrega columnas: nada se renombra ni se borra.
--  docs/arquitectura.md §5, «Base local desactualizada».
-- =============================================================================

-- El servidor ya recibió de esta terminal un local_seq mayor que el último que
-- asignó esta base: es una copia vieja (respaldo restaurado o disco clonado).
-- La caja deja de vender: cada venta repetiría un consecutivo DIAN (regla 6).
-- La marca nunca se borra sola; soporte enrola la caja como terminal nueva.
ALTER TABLE sync_state ADD COLUMN stale_since TEXT;          -- hora del servidor al detectarlo
ALTER TABLE sync_state ADD COLUMN stale_local_seq INTEGER;   -- último local_seq de esta base
ALTER TABLE sync_state ADD COLUMN stale_server_seq TEXT;     -- mayor localSeq recibido (BigInt)
