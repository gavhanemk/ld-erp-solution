-- Step 3 of the after-cutting work (24 Dec 2026): trims that go with a card to its contractor, drawn from what the
-- store issued on the order's requisition (no second stock record) and accounted for by card and contractor.
-- Adds only: one new table. Safe to apply before the code that uses it.

-- CreateTable
CREATE TABLE "process_transfer_trims" (
    "id" TEXT NOT NULL,
    "transferId" TEXT NOT NULL,
    "mrLineId" TEXT NOT NULL,
    "suggestedQty" DECIMAL(12,3),
    "issuedQty" DECIMAL(12,3) NOT NULL,
    "usedQty" DECIMAL(12,3) NOT NULL DEFAULT 0,
    "returnedQty" DECIMAL(12,3) NOT NULL DEFAULT 0,
    "damagedQty" DECIMAL(12,3) NOT NULL DEFAULT 0,
    "shortQty" DECIMAL(12,3) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "process_transfer_trims_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "process_transfer_trims_transferId_idx" ON "process_transfer_trims"("transferId");

-- CreateIndex
CREATE INDEX "process_transfer_trims_mrLineId_idx" ON "process_transfer_trims"("mrLineId");

-- AddForeignKey
ALTER TABLE "process_transfer_trims" ADD CONSTRAINT "process_transfer_trims_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "process_transfers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "process_transfer_trims" ADD CONSTRAINT "process_transfer_trims_mrLineId_fkey" FOREIGN KEY ("mrLineId") REFERENCES "material_requisition_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
