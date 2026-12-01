-- Which product's ad is running (today / this week / a date range). The bot uses
-- the currently-active campaign product as its DEFAULT when a customer gives no
-- other signal (no Click-to-WhatsApp referral, no product mentioned, no prior
-- context) — so a bare "hi" from an ad is scoped to the right product.
-- Active = the current (Sri Lanka) date falls within [starts_on, ends_on].
-- Idempotent.

CREATE TABLE IF NOT EXISTS wa_campaigns (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product    text NOT NULL,                 -- exact catalog product name
  starts_on  date NOT NULL,
  ends_on    date NOT NULL,
  note       text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_wa_campaigns_range ON wa_campaigns (starts_on, ends_on);
