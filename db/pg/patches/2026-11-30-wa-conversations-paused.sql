-- Manual-handover flag for the WhatsApp bot inbox.
-- When the owner takes over a conversation from the admin inbox, `paused` is set
-- so the webhook stops auto-replying for that customer (it still stores inbound
-- messages). Clearing it hands the chat back to the bot. Idempotent.

ALTER TABLE wa_conversations
  ADD COLUMN IF NOT EXISTS paused boolean NOT NULL DEFAULT false;
