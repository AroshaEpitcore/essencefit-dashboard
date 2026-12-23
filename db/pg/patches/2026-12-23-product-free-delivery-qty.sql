-- Per-product free-delivery threshold: buy N of THAT product → free delivery.
-- NULL / 0 = no free-delivery offer for that product (admin opts a product in).
-- Replaces the old flat "3+ items total" rule across the WhatsApp bot + website.
ALTER TABLE products ADD COLUMN IF NOT EXISTS freedeliveryqty int;

-- Seed the current live offer so nothing regresses: Corduroy Shorts → free at 3.
UPDATE products
   SET freedeliveryqty = 3
 WHERE lower(name) = lower('Corduroy Shorts')
   AND freedeliveryqty IS NULL;
