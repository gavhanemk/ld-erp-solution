-- The sample BOM is the Masters BOM (owner, 16 Dec 2026, part 2): a sample's
-- material rows are built from DRAFT BOMs of its development style, so each
-- row names the BOM it came from, and keeps that BOM line's per-size
-- quantities.
--
-- Additive only: two nullable columns, a foreign key and an index. Rows from
-- before stay as they are (no BOM). Safe to apply before the code that uses it.

-- AlterTable
ALTER TABLE "sample_materials" ADD COLUMN "bomId" TEXT,
ADD COLUMN "sizeQty" JSONB;

-- CreateIndex
CREATE INDEX "sample_materials_bomId_idx" ON "sample_materials"("bomId");

-- AddForeignKey
ALTER TABLE "sample_materials" ADD CONSTRAINT "sample_materials_bomId_fkey" FOREIGN KEY ("bomId") REFERENCES "bom"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
