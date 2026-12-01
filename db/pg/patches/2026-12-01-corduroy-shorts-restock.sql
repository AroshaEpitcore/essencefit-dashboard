-- New stock-in for "Corduroy Shorts" (298 units total).
-- Sizes 28/30/32/34/36/38/40 x 7 colours (Black, Navy, Gold, Ash, Dark Brown,
-- Beige, Maroon). Only non-zero cells are listed.
--
-- Pricing by size:  38 & 40 -> cost 800 / sell 1650;  all others -> 750 / 1500.
--
-- Existing variants get qty += new qty and prices refreshed; missing variants
-- (e.g. all Gold, all 38/40) are inserted. Every touched variant gets a
-- stock-add history row. Runs in one transaction.
--
-- NOTE: not idempotent -- re-running ADDS the quantities again. Run once.

BEGIN;

WITH p AS (SELECT id FROM products WHERE name = 'Corduroy Shorts' LIMIT 1),
matrix(colour, size, qty) AS (VALUES
  ('Black','30',5),('Black','32',7),('Black','34',8),('Black','36',7),('Black','38',7),('Black','40',8),
  ('Navy','30',9),('Navy','32',13),('Navy','34',8),('Navy','36',10),('Navy','38',10),('Navy','40',11),
  ('Gold','28',4),('Gold','30',3),('Gold','32',6),('Gold','34',3),('Gold','36',2),('Gold','38',3),('Gold','40',3),
  ('Ash','28',3),('Ash','30',12),('Ash','32',11),('Ash','34',12),('Ash','36',7),('Ash','38',11),('Ash','40',10),
  ('Dark Brown','28',3),('Dark Brown','30',3),('Dark Brown','32',4),('Dark Brown','34',5),('Dark Brown','36',1),('Dark Brown','38',2),
  ('Beige','28',4),('Beige','30',7),('Beige','32',10),('Beige','34',7),('Beige','36',5),('Beige','38',5),('Beige','40',9),
  ('Maroon','30',5),('Maroon','32',10),('Maroon','34',5),('Maroon','36',8),('Maroon','38',7),('Maroon','40',5)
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
  SET qty = pv.qty + r.qty,
      costprice = r.costprice,
      sellingprice = r.sellingprice
  FROM resolved r
  WHERE pv.productid = r.productid AND pv.sizeid = r.sizeid AND pv.colorid = r.colorid
  RETURNING pv.id, r.qty AS addedqty, pv.qty AS newqty, pv.sellingprice
),
ins AS (
  INSERT INTO productvariants (productid, sizeid, colorid, qty, costprice, sellingprice)
  SELECT r.productid, r.sizeid, r.colorid, r.qty, r.costprice, r.sellingprice
  FROM resolved r
  WHERE NOT EXISTS (
    SELECT 1 FROM productvariants pv
    WHERE pv.productid = r.productid AND pv.sizeid = r.sizeid AND pv.colorid = r.colorid
  )
  RETURNING id, qty AS addedqty, qty AS newqty, sellingprice
)
INSERT INTO stockhistory (variantid, changeqty, reason, previousqty, newqty, priceatchange, createdat)
SELECT id, addedqty, 'stock-add', newqty - addedqty, newqty, sellingprice, now() FROM upd
UNION ALL
SELECT id, addedqty, 'stock-add', 0,                 newqty, sellingprice, now() FROM ins;

COMMIT;
