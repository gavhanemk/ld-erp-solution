-- Rollback, tested on local copies of the live backup (1 Dec 2026): it refuses while customer opening lines or item
-- variants exist, then drops only what 20261130210000_item_variants and 20261201130000_opening_stock_owner added.
-- Run only with the owner's explicit approval, after a fresh backup, with search_path irrelevant (names are schema-qualified).
-- Rollback of 20261201130000_opening_stock_owner and 20261130210000_item_variants (run as one transaction).

BEGIN;

DO $$
DECLARE customer_lines int; variant_items int;
BEGIN
  SELECT count(*) INTO customer_lines FROM ld_erp.opening_stock_lines WHERE ownership <> 'OWNED' OR "ownerCustomerId" IS NOT NULL;
  SELECT count(*) INTO variant_items FROM ld_erp.items WHERE "parentItemId" IS NOT NULL;
  IF customer_lines > 0 OR variant_items > 0 THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED: % customer opening lines and % item variants would lose their owner or parent. Reverse or move them first.', customer_lines, variant_items;
  END IF;
END $$;

ALTER TABLE ld_erp.opening_stock_lines DROP CONSTRAINT IF EXISTS "opening_stock_lines_ownerCustomerId_fkey";

DROP INDEX IF EXISTS ld_erp."opening_stock_lines_ownerCustomerId_idx";

ALTER TABLE ld_erp.opening_stock_lines DROP COLUMN IF EXISTS "ownerCustomerId", DROP COLUMN IF EXISTS "ownership";

DROP TABLE IF EXISTS ld_erp.item_parameter_values;

DROP TABLE IF EXISTS ld_erp.item_category_parameters;

DROP TABLE IF EXISTS ld_erp.parameter_values;

DROP TABLE IF EXISTS ld_erp.parameters;

ALTER TABLE ld_erp.items DROP CONSTRAINT IF EXISTS "items_parentItemId_fkey";

DROP INDEX IF EXISTS ld_erp."items_parentItemId_variantKey_key";

DROP INDEX IF EXISTS ld_erp."items_parentItemId_idx";

ALTER TABLE ld_erp.items DROP COLUMN IF EXISTS "parentItemId", DROP COLUMN IF EXISTS "variantKey", DROP COLUMN IF EXISTS "size";

DELETE FROM ld_erp._prisma_migrations WHERE migration_name IN ('20261130210000_item_variants', '20261201130000_opening_stock_owner');

COMMIT;

