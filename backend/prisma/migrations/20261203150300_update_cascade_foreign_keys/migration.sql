BEGIN;

ALTER TABLE "conversations"
DROP CONSTRAINT "conversations_userId_fkey";

ALTER TABLE "conversations"
ADD CONSTRAINT "conversations_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "users"("id")
ON DELETE CASCADE
ON UPDATE CASCADE;

ALTER TABLE "messages"
DROP CONSTRAINT "messages_conversationId_fkey";

ALTER TABLE "messages"
ADD CONSTRAINT "messages_conversationId_fkey"
FOREIGN KEY ("conversationId") REFERENCES "conversations"("id")
ON DELETE CASCADE
ON UPDATE CASCADE;

COMMIT;
