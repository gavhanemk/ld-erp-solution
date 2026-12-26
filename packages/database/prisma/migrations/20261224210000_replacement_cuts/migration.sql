-- Step 6 of the after-cutting work (24 Dec 2026, the owner's decision 1): rejected pieces cut again. A cutting issue keeps the
-- bundle it replaces and how many pieces; the new bundles keep the bundle they replace.
-- Adds only: three nullable columns. Safe to apply before the code that uses them.

-- AlterTable
ALTER TABLE "cutting_orders" ADD COLUMN "replacesBundleId" TEXT,
ADD COLUMN "replacesQty" INTEGER;

-- AlterTable
ALTER TABLE "production_bundles" ADD COLUMN "replacesId" TEXT;
