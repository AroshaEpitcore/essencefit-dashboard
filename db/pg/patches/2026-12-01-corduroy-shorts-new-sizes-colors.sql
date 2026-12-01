-- Add new global sizes (38, 40) and colours (Ash, Gold).
-- These live in the shared sizes/colors tables (same as 30/32/34/36 etc.).
-- Idempotent: guarded by NOT EXISTS.

BEGIN;

INSERT INTO sizes (name)
SELECT s FROM (VALUES ('38'),('40')) v(s)
WHERE NOT EXISTS (SELECT 1 FROM sizes z WHERE z.name = v.s);

INSERT INTO colors (name)
SELECT c FROM (VALUES ('Ash'),('Gold')) v(c)
WHERE NOT EXISTS (SELECT 1 FROM colors k WHERE k.name = v.c);

COMMIT;
