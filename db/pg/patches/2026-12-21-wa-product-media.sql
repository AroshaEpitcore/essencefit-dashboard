-- WhatsApp bot product images per catalog product, managed from the admin
-- /wa-images dashboard. Image files live in Supabase Storage (public bucket, via
-- /api/upload); this table only holds their public CDN URLs — so the repo and the
-- Vercel deployment never fill up with image files.
--
-- Three slots per product:
--   collage_urls   — the proactive "first send" image(s), shown automatically when
--                    a customer first engages with the product (current behaviour).
--   colours_url    — ONE colours image, sent ONLY when the customer asks for colours.
--   size_chart_url — the size chart, sent on a size-chart request.
--
-- Products with no row (or an empty slot) fall back to the hardcoded public/wa
-- images, so rollout is safe and incremental. Idempotent.

CREATE TABLE IF NOT EXISTS wa_product_media (
  product        text PRIMARY KEY,                    -- exact catalog product name
  collage_urls   jsonb NOT NULL DEFAULT '[]'::jsonb,  -- first-send collage image URLs
  colours_url    text,                                -- single colours image (on ask)
  size_chart_url text,                                -- size chart image URL
  updated_at     timestamptz NOT NULL DEFAULT now()
);
