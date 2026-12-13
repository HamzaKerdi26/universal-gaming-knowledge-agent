-- CreateEnum
CREATE TYPE "ChatSubmissionStatus" AS ENUM ('pending', 'completed', 'incomplete');

-- CreateTable
CREATE TABLE "chat_submissions" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "idempotencyKey" UUID NOT NULL,
    "conversationId" TEXT NOT NULL,
    "userMessageId" TEXT,
    "assistantMessageId" TEXT,
    "requestHash" CHAR(64) NOT NULL,
    "status" "ChatSubmissionStatus" NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseExpiresAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chat_submissions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "chat_submissions_userMessageId_key" ON "chat_submissions"("userMessageId");

-- CreateIndex
CREATE UNIQUE INDEX "chat_submissions_assistantMessageId_key" ON "chat_submissions"("assistantMessageId");

-- CreateIndex
CREATE INDEX "chat_submissions_conversationId_createdAt_idx" ON "chat_submissions"("conversationId", "createdAt");

-- CreateIndex
CREATE INDEX "chat_submissions_status_leaseExpiresAt_idx" ON "chat_submissions"("status", "leaseExpiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "chat_submissions_userId_idempotencyKey_key" ON "chat_submissions"("userId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "conversations_id_userId_key" ON "conversations"("id", "userId");

-- AddForeignKey
ALTER TABLE "chat_submissions" ADD CONSTRAINT "chat_submissions_conversationId_userId_fkey" FOREIGN KEY ("conversationId", "userId") REFERENCES "conversations"("id", "userId") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "chat_submissions" ADD CONSTRAINT "chat_submissions_userMessageId_fkey" FOREIGN KEY ("userMessageId") REFERENCES "messages"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "chat_submissions" ADD CONSTRAINT "chat_submissions_assistantMessageId_fkey" FOREIGN KEY ("assistantMessageId") REFERENCES "messages"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
