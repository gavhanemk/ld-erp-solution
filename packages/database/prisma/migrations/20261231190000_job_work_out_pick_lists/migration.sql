-- One QR for all on a Job Work Out (31 Dec 2026, the owner: "Generate one combined QR. Scanning it should process all
-- selected stickers together"): the store phone's list now also serves an order's send to the job worker. A list names
-- its requisition or its order. Adds a column and drops a NOT NULL: every saved list reads as before. Safe to apply
-- before the code.

-- AlterTable
ALTER TABLE "issue_pick_lists" ALTER COLUMN "mrId" DROP NOT NULL,
ADD COLUMN "moId" TEXT;

-- CreateIndex
CREATE INDEX "issue_pick_lists_moId_idx" ON "issue_pick_lists"("moId");

-- AddForeignKey
ALTER TABLE "issue_pick_lists" ADD CONSTRAINT "issue_pick_lists_moId_fkey" FOREIGN KEY ("moId") REFERENCES "manufacturing_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
