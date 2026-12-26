-- A packing item's own size, in inches (26 Dec 2026 BOM audit): "Poly Bag
-- 10x14" had its size typed into the name, where nothing else could read it.
-- Additive only, all nullable: nothing to backfill, existing items untouched.

-- AlterTable
ALTER TABLE "items" ADD COLUMN     "lengthIn" DECIMAL(8,2),
ADD COLUMN     "widthIn" DECIMAL(8,2),
ADD COLUMN     "heightIn" DECIMAL(8,2);
