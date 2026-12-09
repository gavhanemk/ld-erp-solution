-- Flexible receiving (9 Dec 2026). Additive only: two optional links on order lines
-- to the document that closed them, and a marker on the shortage note a bill raises.

-- AlterTable
ALTER TABLE "purchase_order_lines" ADD COLUMN "shortCloseNoteId" TEXT,
ADD COLUMN "shortCloseGrnId" TEXT;

-- AlterTable
ALTER TABLE "purchase_notes" ADD COLUMN "raisedForShortfall" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "purchase_order_lines_shortCloseNoteId_idx" ON "purchase_order_lines"("shortCloseNoteId");

-- CreateIndex
CREATE INDEX "purchase_order_lines_shortCloseGrnId_idx" ON "purchase_order_lines"("shortCloseGrnId");

-- AddForeignKey
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_shortCloseNoteId_fkey" FOREIGN KEY ("shortCloseNoteId") REFERENCES "purchase_notes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_shortCloseGrnId_fkey" FOREIGN KEY ("shortCloseGrnId") REFERENCES "grn"("id") ON DELETE SET NULL ON UPDATE CASCADE;
