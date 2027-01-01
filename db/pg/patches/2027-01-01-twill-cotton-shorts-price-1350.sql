-- Change "Twill Cotton Shorts" selling price 1400 -> 1350.
-- Updates BOTH the products row and every variant (resolveVariant prefers the
-- variant's SellingPrice via COALESCE(v.SellingPrice, p.SellingPrice), so the
-- variants must change too or the bot/storefront keeps quoting 1400).
-- Cost (750) is untouched.
--
-- Idempotent: re-running just re-sets 1350. No stock / history changes.
-- Run with: node db/pg/apply.mjs db/pg/patches/2027-01-01-twill-cotton-shorts-price-1350.sql

BEGIN;

UPDATE products
SET sellingprice = 1350
WHERE name = 'Twill Cotton Shorts';

UPDATE productvariants
SET sellingprice = 1350
WHERE productid = (SELECT id FROM products WHERE name = 'Twill Cotton Shorts' LIMIT 1);

COMMIT;
