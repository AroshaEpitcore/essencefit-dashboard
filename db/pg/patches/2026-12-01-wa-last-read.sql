-- Track when the owner last opened a WhatsApp conversation in the admin inbox,
-- so the list can show a red "unread" badge when a customer has messaged since.
-- Idempotent.
ALTER TABLE wa_conversations
  ADD COLUMN IF NOT EXISTS last_read_at timestamptz;
