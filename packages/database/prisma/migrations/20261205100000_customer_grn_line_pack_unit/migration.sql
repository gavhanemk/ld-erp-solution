-- Job Work In: what a line's material came packed in (5 Dec 2026), from Units
-- of Measure: Roll, Box, Packet, Set. Its rolls are one per package, each with
-- what was counted in it, in the item's own unit. Empty on every existing row:
-- those lines read exactly as before.

-- AlterTable
ALTER TABLE "customer_grn_lines" ADD COLUMN IF NOT EXISTS "packUomId" TEXT;

-- AddForeignKey
ALTER TABLE "customer_grn_lines" ADD CONSTRAINT "customer_grn_lines_packUomId_fkey" FOREIGN KEY ("packUomId") REFERENCES "uom"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
