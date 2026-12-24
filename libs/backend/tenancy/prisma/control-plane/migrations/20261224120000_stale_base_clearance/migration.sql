-- Desbloqueo de base vieja por soporte (docs/specs/protocolo-sync.md, «Base
-- restaurada»). Columnas aditivas y nulas (expand, regla 12): un backend
-- anterior las ignora.
ALTER TABLE "DeviceRegistration" ADD COLUMN "staleClearedAt" TIMESTAMP(3),
ADD COLUMN "staleClearedBy" UUID,
ADD COLUMN "staleClearReason" TEXT;
