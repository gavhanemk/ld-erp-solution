-- "Packed as" on Receive goods lists the Units of Measure master (4 Dec 2026):
-- the unit picked ("Lump") is kept on the receipt line and on its stickers,
-- printed in place of the pack type's own word. Two nullable columns only;
-- every existing row stays empty and reads as before.

-- AlterTable
ALTER TABLE "grn_lines" ADD COLUMN IF NOT EXISTS "packUnit" TEXT;

-- AlterTable
ALTER TABLE "stock_packages" ADD COLUMN IF NOT EXISTS "packUnit" TEXT;
