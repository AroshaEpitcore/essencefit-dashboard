-- Add product "Twill Cotton Shorts" under the Shorts category.
-- Sizes 30/32/34/36 x 6 colours (Black, Beige, Light Beige, Dark Blue, Ash,
-- Brown). First stock-in: 23 non-zero variants, 150 units total.
--   30 -> 40, 32 -> 50, 34 -> 40, 36 -> 20.  (36 has no Dark Blue.)
--
-- Pricing: cost 750 / sell 1400 / utilities 0, all variants.
-- Free delivery at 3+ of this product (matches every Shorts-category product).
--
-- Idempotent: safe to re-run (ON CONFLICT / NOT EXISTS guards; variants are
-- inserted only if missing, so quantities are NOT double-added on re-run).
-- Run with: node db/pg/apply.mjs db/pg/patches/2026-12-28-twill-cotton-shorts.sql
-- Plain SQL only (no \set) so apply.mjs runs it as-is.

BEGIN;

-- 1. Category (exists already, but guard anyway)
INSERT INTO categories (name)
SELECT 'Shorts'
WHERE NOT EXISTS (SELECT 1 FROM categories WHERE lower(name) = 'shorts');

-- 2. Sizes
INSERT INTO sizes (name)
SELECT s FROM (VALUES ('30'),('32'),('34'),('36')) v(s)
WHERE NOT EXISTS (SELECT 1 FROM sizes z WHERE z.name = v.s);

-- 3. Colours ('Light Beige' and 'Dark Blue' are new globally)
INSERT INTO colors (name)
SELECT c FROM (VALUES ('Black'),('Beige'),('Light Beige'),('Dark Blue'),('Ash'),('Brown')) v(c)
WHERE NOT EXISTS (SELECT 1 FROM colors k WHERE k.name = v.c);

-- 4. Product
INSERT INTO products (categoryid, name, sku, costprice, sellingprice, utilities, freedeliveryqty)
SELECT (SELECT id FROM categories WHERE lower(name) = 'shorts' LIMIT 1),
       'Twill Cotton Shorts',
       'TWILL-COTTON-SHORTS-' || to_char(now(), 'YYYYMMDDHH24MISS'),
       750, 1400, 0, 3
WHERE NOT EXISTS (SELECT 1 FROM products WHERE name = 'Twill Cotton Shorts');

-- 4b. Slug (storefront URL). Mirrors slugWithId(name, id); a NULL slug renders
-- /product/null. Stable if later re-saved in admin.
UPDATE products
SET slug = 'twill-cotton-shorts-' || substr(replace(id::text, '-', ''), 1, 8)
WHERE name = 'Twill Cotton Shorts' AND slug IS NULL;

-- 5. Variants + stock-in history (qty > 0 only; insert-if-missing)
WITH p AS (SELECT id FROM products WHERE name = 'Twill Cotton Shorts' LIMIT 1),
matrix(colour, size, qty) AS (VALUES
  ('Black','30',8),('Black','32',11),('Black','34',8),('Black','36',5),
  ('Beige','30',7),('Beige','32',8),('Beige','34',9),('Beige','36',3),
  ('Light Beige','30',8),('Light Beige','32',8),('Light Beige','34',8),('Light Beige','36',4),
  ('Dark Blue','30',6),('Dark Blue','32',9),('Dark Blue','34',4),
  ('Ash','30',8),('Ash','32',8),('Ash','34',6),('Ash','36',7),
  ('Brown','30',3),('Brown','32',6),('Brown','34',5),('Brown','36',1)
),
resolved AS (
  SELECT p.id AS productid, z.id AS sizeid, k.id AS colorid, m.qty
  FROM matrix m
  CROSS JOIN p
  JOIN sizes z  ON z.name = m.size
  JOIN colors k ON k.name = m.colour
),
ins AS (
  INSERT INTO productvariants (productid, sizeid, colorid, qty, costprice, sellingprice)
  SELECT r.productid, r.sizeid, r.colorid, r.qty, 750, 1400
  FROM resolved r
  WHERE NOT EXISTS (
    SELECT 1 FROM productvariants pv
    WHERE pv.productid = r.productid AND pv.sizeid = r.sizeid AND pv.colorid = r.colorid
  )
  RETURNING id, qty, sellingprice
)
INSERT INTO stockhistory (variantid, changeqty, reason, previousqty, newqty, priceatchange, createdat)
SELECT id, qty, 'stock-add', 0, qty, sellingprice, now() FROM ins;

COMMIT;
