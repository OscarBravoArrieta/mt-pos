-- Índice para el mayor localSeq de una terminal en SyncConflict
-- (TerminalProgress: en cada syncPush/syncPull y al emparejar;
-- docs/arquitectura.md §5). Solo agrega: expand. La tabla es pequeña: el
-- bloqueo de escritura de CREATE INDEX dura poco en cada tenant.
-- CreateIndex
CREATE INDEX "SyncConflict_terminalId_localSeq_idx" ON "SyncConflict"("terminalId", "localSeq");
