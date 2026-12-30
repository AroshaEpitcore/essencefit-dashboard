-- Renew "Corduroy Shorts" stock: zero out ALL current variants, then load a
-- fresh count. Prices unchanged: sizes 38 & 40 -> cost 800 / sell 1650;
-- all other sizes -> cost 750 / sell 1500.
--
-- New matrix: 7 sizes x (Beige, Dark Brown, Ash, Gold, Navy, Dark Ash, Maroon,
-- Black). 28 non-zero cells, 94 units total.
--   28->8, 30->23, 32->19, 34->4, 36->3, 38->19, 40->18.
-- 'Dark Ash' is a NEW colour (distinct from the existing 'Ash - Dark gray').
--
-- Every cleared variant gets a 'stock-remove' history row; every reloaded
-- variant gets a 'stock-add' row (previousqty 0, since just cleared).
-- Qty is SET (not incremented), so re-running lands the same final state
-- (only extra history rows). Run with:
--   node db/pg/apply.mjs db/pg/patches/2026-12-28-corduroy-shorts-renew.sql

BEGIN;

-- 1. New colour 'Dark Ash' (others already exist)
INSERT INTO colors (name)
SELECT 'Dark Ash'
WHERE NOT EXISTS (SELECT 1 FROM colors WHERE name = 'Dark Ash');

-- 2. Clear ALL current Corduroy Shorts stock (zero every non-zero variant)
WITH p AS (SELECT id FROM products WHERE name = 'Corduroy Shorts' LIMIT 1),
old AS (
  SELECT pv.id, pv.qty AS prevqty, pv.sellingprice
  FROM productvariants pv
  JOIN p ON pv.productid = p.id
  WHERE pv.qty <> 0
),
upd AS (
  UPDATE productvariants pv
  SET qty = 0
  FROM old
  WHERE pv.id = old.id
  RETURNING pv.id
)
INSERT INTO stockhistory (variantid, changeqty, reason, previousqty, newqty, priceatchange, createdat)
SELECT o.id, -o.prevqty, 'stock-remove', o.prevqty, 0, o.sellingprice, now()
FROM old o;

-- 3. Load the fresh counts (update existing variant to new qty; insert if missing)
WITH p AS (SELECT id FROM products WHERE name = 'Corduroy Shorts' LIMIT 1),
matrix(colour, size, qty) AS (VALUES
  ('Beige','28',2),('Dark Brown','28',3),('Ash','28',2),('Gold','28',1),
  ('Ash','30',11),('Navy','30',5),('Dark Brown','30',3),('Dark Ash','30',1),('Beige','30',3),
  ('Maroon','32',3),('Dark Brown','32',2),('Beige','32',7),('Navy','32',4),('Ash','32',3),
  ('Ash','34',4),
  ('Gold','36',1),('Navy','36',2),
  ('Maroon','38',5),('Dark Ash','38',2),('Ash','38',3),('Navy','38',5),('Black','38',3),('Gold','38',1),
  ('Navy','40',4),('Black','40',2),('Beige','40',5),('Ash','40',5),('Dark Ash','40',2)
),
resolved AS (
  SELECT p.id AS productid, z.id AS sizeid, k.id AS colorid, m.qty,
         CASE WHEN m.size IN ('38','40') THEN 800  ELSE 750  END AS costprice,
         CASE WHEN m.size IN ('38','40') THEN 1650 ELSE 1500 END AS sellingprice
  FROM matrix m
  CROSS JOIN p
  JOIN sizes z  ON z.name = m.size
  JOIN colors k ON k.name = m.colour
),
upd AS (
  UPDATE productvariants pv
  SET qty = r.qty,
      costprice = r.costprice,
      sellingprice = r.sellingprice
  FROM resolved r
  WHERE pv.productid = r.productid AND pv.sizeid = r.sizeid AND pv.colorid = r.colorid
  RETURNING pv.id, r.qty AS newqty, pv.sellingprice
),
ins AS (
  INSERT INTO productvariants (productid, sizeid, colorid, qty, costprice, sellingprice)
  SELECT r.productid, r.sizeid, r.colorid, r.qty, r.costprice, r.sellingprice
  FROM resolved r
  WHERE NOT EXISTS (
    SELECT 1 FROM productvariants pv
    WHERE pv.productid = r.productid AND pv.sizeid = r.sizeid AND pv.colorid = r.colorid
  )
  RETURNING id, qty AS newqty, sellingprice
)
INSERT INTO stockhistory (variantid, changeqty, reason, previousqty, newqty, priceatchange, createdat)
SELECT id, newqty, 'stock-add', 0, newqty, sellingprice, now() FROM upd
UNION ALL
SELECT id, newqty, 'stock-add', 0, newqty, sellingprice, now() FROM ins;

COMMIT;
