-- A BOM may cover several colours of its style (8 Dec 2026): one BOM for every
-- colour ticked on it, not a BOM per colour. Additive: a new list, filled from
-- each BOM's one colour so every BOM before keeps covering just that colour.

-- AlterTable
ALTER TABLE "bom" ADD COLUMN IF NOT EXISTS "colors" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- Backfill
UPDATE "bom" SET "colors" = ARRAY["color"] WHERE "color" IS NOT NULL AND btrim("color") <> '';
