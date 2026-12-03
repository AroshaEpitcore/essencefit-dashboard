-- Reprice Corduroy Shorts sizes 38 & 40: cost 800->850, selling 1650->1700.
-- Affects future orders/display only; past Sales rows keep their snapshot prices.
-- Idempotent.

BEGIN;

UPDATE productvariants pv
SET costprice = 850, sellingprice = 1700
FROM products p, sizes z
WHERE pv.productid = p.id
  AND pv.sizeid = z.id
  AND p.name = 'Corduroy Shorts'
  AND z.name IN ('38','40');

COMMIT;
