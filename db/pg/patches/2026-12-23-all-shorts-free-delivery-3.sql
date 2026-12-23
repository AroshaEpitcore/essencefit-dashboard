-- All products in the "Shorts" category get free delivery at 3+ of that product.
-- "Make all short types 3+ delivery free." Category-based (not name matching) so
-- every shorts product is covered: Ceylon Short, Ck Sport short, Corduroy Shorts,
-- Dryfit Plain Shorts, Eddie bauer, Hurley Beach Short.
UPDATE products
   SET freedeliveryqty = 3
 WHERE categoryid = (SELECT id FROM categories WHERE lower(name) = lower('Shorts'));
