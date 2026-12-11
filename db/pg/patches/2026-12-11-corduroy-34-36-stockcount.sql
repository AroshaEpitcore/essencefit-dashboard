-- Reconcile Corduroy Shorts sizes 34 & 36 to a physical stock count (SET, not ADD).
-- The counts below ARE the real current on-hand stock for these two sizes; any
-- colour not listed is treated as 0. "Dark ash" maps to the existing colour
-- "Ash - Dark gray" (no 34 variant existed, so it is inserted).
--
-- Net changes: 34 Navy 4->3, 34 Ash 8->6, 34 Ash-Dark gray (new) ->2,
--              36 Maroon 0->1, 36 Gold 0->2, 36 Navy 2->3, 36 Dark Brown 0->1,
--              36 Ash 1->0.  (34 Black 1 and 36 Beige 1 already correct.)
-- Each changed/added variant gets a stockhistory row. One transaction.
-- NOTE: SET semantics -- safe to re-run (converges to the same values).

BEGIN;

WITH p AS (SELECT id FROM products WHERE name = 'Corduroy Shorts' LIMIT 1),
target(size, colour, newqty) AS (VALUES
  ('34','Navy',3),
  ('34','Ash',6),
  ('34','Ash - Dark gray',2),
  ('36','Maroon',1),
  ('36','Gold',2),
  ('36','Navy',3),
  ('36','Dark Brown',1),
  ('36','Ash',0)
),
resolved AS (
  SELECT p.id AS productid, z.id AS sizeid, k.id AS colorid, t.newqty
  FROM target t
  CROSS JOIN p
  JOIN sizes z  ON z.name = t.size
  JOIN colors k ON k.name = t.colour
),
old AS (
  -- Snapshot current qty for existing matching variants (pre-update).
  SELECT pv.id, pv.qty AS prevqty, r.newqty, pv.sellingprice
  FROM productvariants pv
  JOIN resolved r
    ON pv.productid = r.productid AND pv.sizeid = r.sizeid AND pv.colorid = r.colorid
),
upd AS (
  UPDATE productvariants pv
  SET qty = o.newqty
  FROM old o
  WHERE pv.id = o.id AND pv.qty <> o.newqty
  RETURNING pv.id
),
ins AS (
  INSERT INTO productvariants (productid, sizeid, colorid, qty, costprice, sellingprice)
  SELECT r.productid, r.sizeid, r.colorid, r.newqty, 750, 1500
  FROM resolved r
  WHERE NOT EXISTS (
    SELECT 1 FROM productvariants pv
    WHERE pv.productid = r.productid AND pv.sizeid = r.sizeid AND pv.colorid = r.colorid
  )
  RETURNING id, qty AS newqty, sellingprice
)
INSERT INTO stockhistory (variantid, changeqty, reason, previousqty, newqty, priceatchange, createdat)
SELECT o.id, o.newqty - o.prevqty,
       CASE WHEN o.newqty >= o.prevqty THEN 'stock-add' ELSE 'stock-remove' END,
       o.prevqty, o.newqty, o.sellingprice, now()
FROM old o
WHERE o.newqty <> o.prevqty
UNION ALL
SELECT id, newqty, 'stock-add', 0, newqty, sellingprice, now() FROM ins;

COMMIT;
