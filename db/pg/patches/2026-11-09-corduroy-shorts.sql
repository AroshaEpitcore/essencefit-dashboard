-- Add product "Corduroy Shorts" under the Shorts category.
-- Sizes 30/32/34/36 x 7 colours; 26 non-zero variants, 60 units total.
-- Idempotent: safe to re-run (ON CONFLICT / NOT EXISTS guards).
--
-- >>> SET THESE BEFORE RUNNING <<<
--   :cost  = cost price per short
--   :sell  = selling price per short
--   :util  = utilities per unit (0 if none)
--
-- Run inside a single transaction.

BEGIN;

-- Tunable prices (edit these three literals before running)
\set cost 750
\set sell 1500
\set util 0

-- 1. Category
INSERT INTO categories (name)
SELECT 'Shorts'
WHERE NOT EXISTS (SELECT 1 FROM categories WHERE lower(name) = 'shorts');

-- 2. Sizes
INSERT INTO sizes (name)
SELECT s FROM (VALUES ('30'),('32'),('34'),('36')) v(s)
WHERE NOT EXISTS (SELECT 1 FROM sizes z WHERE z.name = v.s);

-- 3. Colours
INSERT INTO colors (name)
SELECT c FROM (VALUES ('Black'),('Brown'),('Dark Brown'),('Beige'),('Maroon'),('Navy'),('Yellow')) v(c)
WHERE NOT EXISTS (SELECT 1 FROM colors k WHERE k.name = v.c);

-- 4. Product
INSERT INTO products (categoryid, name, sku, costprice, sellingprice, utilities)
SELECT (SELECT id FROM categories WHERE lower(name) = 'shorts' LIMIT 1),
       'Corduroy Shorts',
       'CORDUROY-SHORTS-' || to_char(now(), 'YYYYMMDDHH24MISS'),
       :cost, :sell, :util
WHERE NOT EXISTS (SELECT 1 FROM products WHERE name = 'Corduroy Shorts');

-- 4b. Slug (storefront URL). Format mirrors slugWithId(name, id): links render
-- product.Slug, so a NULL slug produces /product/null. Stable if re-saved in admin.
UPDATE products
SET slug = 'corduroy-shorts-' || substr(replace(id::text, '-', ''), 1, 8)
WHERE name = 'Corduroy Shorts' AND slug IS NULL;

-- 5. Variants + stock-in history (qty > 0 only)
WITH p AS (SELECT id FROM products WHERE name = 'Corduroy Shorts' LIMIT 1),
matrix(colour, size, qty) AS (VALUES
  ('Black','30',2),('Black','32',4),('Black','34',4),('Black','36',3),
  ('Brown','30',1),('Brown','32',4),('Brown','34',5),('Brown','36',1),
  ('Dark Brown','30',3),('Dark Brown','32',4),('Dark Brown','34',2),('Dark Brown','36',1),
  ('Beige','30',2),('Beige','32',4),('Beige','34',3),('Beige','36',1),
  ('Maroon','30',1),('Maroon','32',1),('Maroon','34',4),('Maroon','36',1),
  ('Navy','32',2),('Navy','34',1),('Navy','36',3),
  ('Yellow','30',1),('Yellow','32',1),('Yellow','36',1)
),
ins AS (
  INSERT INTO productvariants (productid, sizeid, colorid, qty, costprice, sellingprice)
  SELECT p.id, z.id, k.id, m.qty, :cost, :sell
  FROM matrix m
  CROSS JOIN p
  JOIN sizes z  ON z.name = m.size
  JOIN colors k ON k.name = m.colour
  RETURNING id, qty, sellingprice
)
INSERT INTO stockhistory (variantid, changeqty, reason, previousqty, newqty, priceatchange, createdat)
SELECT id, qty, 'stock-add', 0, qty, sellingprice, now() FROM ins;

COMMIT;
