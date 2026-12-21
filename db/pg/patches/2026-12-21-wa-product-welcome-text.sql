-- Per-product first-contact welcome message for the WhatsApp bot. Editable from
-- /wa-images. On first engagement with a product the bot sends this text, then
-- the collage + size chart, then the size-ask line. Products without a welcome
-- fall through to the AI-written opener (Corduroy keeps its built-in welcome
-- until one is set here). Idempotent.

ALTER TABLE wa_product_media
  ADD COLUMN IF NOT EXISTS welcome_text text;
