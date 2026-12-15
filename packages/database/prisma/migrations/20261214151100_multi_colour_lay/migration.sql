-- Sticker tracking, Phase 9 (14 Dec 2026, docs/16 §23): several colours of one
-- order laid together on one marker. Every colour's cut of such a lay carries
-- the lay's number (its first colour's cut number). Additive: one nullable
-- column and its index; no existing row changes.

-- AlterTable
ALTER TABLE "cutting_orders" ADD COLUMN     "layGroup" TEXT;

-- CreateIndex
CREATE INDEX "cutting_orders_layGroup_idx" ON "cutting_orders"("layGroup");
