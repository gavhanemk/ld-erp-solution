-- Cut pieces received in batches against one issue to a cutting contractor (the
-- owner, 23 Dec 2026): each batch is a cutting of its own, linked to the issue it
-- came back against, which stays open with what is still to come. Optional; adds
-- only: one nullable column, its index and its foreign key. Safe to apply before
-- the code that uses it.

-- AlterTable
ALTER TABLE "cutting_orders" ADD COLUMN     "receiptOfId" TEXT;

-- CreateIndex
CREATE INDEX "cutting_orders_receiptOfId_idx" ON "cutting_orders"("receiptOfId");

-- AddForeignKey
ALTER TABLE "cutting_orders" ADD CONSTRAINT "cutting_orders_receiptOfId_fkey" FOREIGN KEY ("receiptOfId") REFERENCES "cutting_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;
