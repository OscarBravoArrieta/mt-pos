-- CreateTable
CREATE TABLE "SyncRejection" (
    "id" UUID NOT NULL,
    "eventId" UUID NOT NULL,
    "terminalId" UUID NOT NULL,
    "localSeq" BIGINT NOT NULL,
    "eventType" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "event" JSONB NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" UUID,

    CONSTRAINT "SyncRejection_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SyncRejection_eventId_key" ON "SyncRejection"("eventId");

-- CreateIndex
CREATE INDEX "SyncRejection_resolvedAt_idx" ON "SyncRejection"("resolvedAt");
