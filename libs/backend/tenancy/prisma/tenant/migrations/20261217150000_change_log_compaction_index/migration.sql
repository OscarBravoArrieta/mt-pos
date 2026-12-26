-- Índice para compactar la bitácora (app-backend:compact-change-log;
-- docs/arquitectura.md §2): por cada fila busca si hay una más nueva de la
-- misma entidad. Solo agrega: expand. La sucursal se filtra en la fila: cada
-- entidad tiene pocas sucursales distintas en la bitácora.
-- El bloqueo de escritura de CREATE INDEX solo frena a app-admin (las ventas
-- no escriben en la bitácora) y dura poco en cada tenant.
-- CreateIndex
CREATE INDEX "ChangeLog_entity_entityId_version_idx" ON "ChangeLog"("entity", "entityId", "version");
