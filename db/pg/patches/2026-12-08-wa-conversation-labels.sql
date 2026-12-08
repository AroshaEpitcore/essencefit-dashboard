-- WhatsApp inbox labels: tag conversations (New / Ordered / Paid / Follow-up …)
-- so the owner can organise and filter chats. Additive + idempotent.

ALTER TABLE wa_conversations
  ADD COLUMN IF NOT EXISTS labels jsonb NOT NULL DEFAULT '[]'::jsonb;
