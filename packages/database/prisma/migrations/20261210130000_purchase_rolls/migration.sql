-- Purchase rolls (10 Dec 2026). Additive only: a table of rolls under each purchase
-- receipt line, an optional link from a receipt line to its lot record, and an
-- optional link from a sticker to its roll. Nothing existing is changed.

-- AlterTable
ALTER TABLE "grn_lines" ADD COLUMN "lotId" TEXT;

-- AlterTable
ALTER TABLE "stock_packages" ADD COLUMN "grnRollId" TEXT;

-- CreateTable
CREATE TABLE "grn_rolls" (
    "id" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "rollNo" INTEGER NOT NULL,
    "rollKey" TEXT NOT NULL,
    "qty" DECIMAL(10,3) NOT NULL,
    "designNo" TEXT,
    "shadeLot" TEXT,
    "note" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "grn_rolls_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "grn_rolls_lineId_idx" ON "grn_rolls"("lineId");

-- CreateIndex
CREATE INDEX "grn_rolls_rollKey_idx" ON "grn_rolls"("rollKey");

-- CreateIndex
CREATE INDEX "grn_lines_lotId_idx" ON "grn_lines"("lotId");

-- CreateIndex
CREATE INDEX "stock_packages_grnRollId_idx" ON "stock_packages"("grnRollId");

-- AddForeignKey
ALTER TABLE "grn_lines" ADD CONSTRAINT "grn_lines_lotId_fkey" FOREIGN KEY ("lotId") REFERENCES "lots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grn_rolls" ADD CONSTRAINT "grn_rolls_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "grn_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_packages" ADD CONSTRAINT "stock_packages_grnRollId_fkey" FOREIGN KEY ("grnRollId") REFERENCES "grn_rolls"("id") ON DELETE SET NULL ON UPDATE CASCADE;
