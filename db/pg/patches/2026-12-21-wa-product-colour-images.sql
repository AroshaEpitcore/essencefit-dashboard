-- Per-colour images for the WhatsApp bot. In addition to the collage / single
-- colours / size-chart slots, each product can have ONE image per colour
-- (e.g. {"Black": "https://…", "Navy": "https://…"}). When a customer asks to
-- SEE a specific colour, the bot sends that colour's image. Managed from
-- /wa-images; files live in Supabase Storage, this holds only the URLs.
-- Idempotent.

ALTER TABLE wa_product_media
  ADD COLUMN IF NOT EXISTS colour_images jsonb NOT NULL DEFAULT '{}'::jsonb;
