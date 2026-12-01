-- Remember which bot images (size chart / colours / product photos) have already
-- been sent in a conversation, so the bot doesn't re-send them every turn
-- (spammy). Auto/proactive sends happen once; an explicit customer request
-- ("size chart?", "colours?") still re-sends. Idempotent.

ALTER TABLE wa_conversations
  ADD COLUMN IF NOT EXISTS sent_images jsonb NOT NULL DEFAULT '[]'::jsonb;
