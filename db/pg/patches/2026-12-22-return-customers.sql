-- Returned Order (RTO) Customer Management.
--
-- An RTO customer = someone whose DISPATCHED parcel came back to us (refused or
-- not collected) — a real loss (outbound + return courier, ~Rs 900). We also let
-- an admin manually add anyone they want to block.
--
--   * The RTO signal is delivery status reaching 'Returned' (post-dispatch), or a
--     dispatched order being canceled/deleted. A pre-dispatch cancellation is NOT
--     an RTO and must never land here.
--   * Being flagged is NOT being blocked. A returned parcel only ADDS the customer
--     to this list (with the reason + loss) for review — it never auto-blocks.
--   * A customer is blocked ONLY when an admin explicitly sets is_restricted.
--     Simply having placed (or even returned) an order before NEVER restricts.
--
-- Keyed by phone_norm: the canonical 9-digit phone key (see normalizePhone in
-- src/lib/phoneMask.ts) so one person is one row across every number format and
-- the WhatsApp id. Idempotent.

CREATE TABLE IF NOT EXISTS return_customers (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_norm     text NOT NULL,                 -- canonical 9-digit key (unique)
  phone          text,                          -- last-seen raw phone (display)
  name           text,                          -- last-seen name (display)
  is_restricted  boolean NOT NULL DEFAULT false, -- TRUE = blocked from ordering (admin-set only)
  reason         text,                          -- why flagged / restriction reason
  notes          text,                          -- free-form admin notes
  returned_count integer NOT NULL DEFAULT 0,    -- # of returned-parcel (RTO) events seen
  total_loss     numeric(18,2) NOT NULL DEFAULT 0, -- running sum of estimated RTO loss
  source         text,                          -- how first flagged: returned | cancel | delete | manual
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_return_customers_phone_norm
  ON return_customers (phone_norm);

CREATE INDEX IF NOT EXISTS idx_return_customers_restricted
  ON return_customers (is_restricted, updated_at DESC);

-- Audit timeline: one row per thing that happened to a return customer, so the
-- admin can see WHY they were flagged / restricted and when.
CREATE TABLE IF NOT EXISTS return_customer_events (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  return_customer_id uuid NOT NULL REFERENCES return_customers(id) ON DELETE CASCADE,
  event              text NOT NULL,             -- returned | cancel | delete | manual | restricted | unrestricted
  reason             text,
  order_id           uuid,                      -- the returned order (if any)
  loss               numeric(18,2) NOT NULL DEFAULT 0, -- estimated loss for this returned order
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_return_customer_events_cust
  ON return_customer_events (return_customer_id, created_at DESC);
