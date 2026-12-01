-- Clear ALL current stock of "Corduroy Shorts" (set every variant qty to 0).
-- Keeps the product, category, sizes, colours and variant rows intact -- only
-- the on-hand quantity is zeroed. Each zeroed variant gets a stock-remove
-- history row for the audit trail.
-- Idempotent: re-running is a no-op once all variants are already at 0.

BEGIN;

WITH p AS (SELECT id FROM products WHERE name = 'Corduroy Shorts' LIMIT 1),
old AS (
  -- Snapshot the on-hand qty BEFORE the update (all CTEs see one snapshot).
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

COMMIT;
