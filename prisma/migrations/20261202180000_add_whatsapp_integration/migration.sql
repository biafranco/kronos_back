ALTER TABLE "AIConversation" ADD COLUMN "origin" "Origin" NOT NULL DEFAULT 'MANUAL';

ALTER TABLE "WhatsAppAccount" ALTER COLUMN "phone" DROP NOT NULL,
ADD COLUMN "linkPhone" TEXT,
ADD COLUMN "linkIssuedAt" TIMESTAMP(3),
ADD COLUMN "linkAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "conversationId" TEXT;

CREATE UNIQUE INDEX "WhatsAppAccount_conversationId_key" ON "WhatsAppAccount"("conversationId");
CREATE INDEX "WhatsAppAccount_linkPhone_idx" ON "WhatsAppAccount"("linkPhone");
CREATE INDEX "WhatsAppMessage_accountId_createdAt_idx" ON "WhatsAppMessage"("accountId", "createdAt");

ALTER TABLE "WhatsAppAccount" ADD CONSTRAINT "WhatsAppAccount_conversationId_fkey"
FOREIGN KEY ("conversationId") REFERENCES "AIConversation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "WhatsAppInbound" (
    "providerId" TEXT NOT NULL,
    "payload" JSONB,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimedAt" TIMESTAMP(3),
    CONSTRAINT "WhatsAppInbound_pkey" PRIMARY KEY ("providerId")
);
CREATE INDEX "WhatsAppInbound_status_receivedAt_idx" ON "WhatsAppInbound"("status", "receivedAt");
