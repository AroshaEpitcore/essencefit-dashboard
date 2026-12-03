-- Track whether the free within-24h "did you order?" follow-up has been sent to a
-- customer, so it only ever goes once. Idempotent.
ALTER TABLE wa_conversations
  ADD COLUMN IF NOT EXISTS followup_sent_at timestamptz;
