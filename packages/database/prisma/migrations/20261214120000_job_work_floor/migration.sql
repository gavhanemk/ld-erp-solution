-- Job Work Out Phase 5 (docs/15 §16): the Production Floor joins.
-- Floor challans carry a value per piece (R56), floor vendor returns make
-- charges and debit-note proposals (R57). Adds only; nothing is dropped or
-- rewritten, and the old code never reads or writes these columns.

-- AlterEnum
ALTER TYPE "JobWorkChargeSource" ADD VALUE 'FLOOR_RETURN';

-- AlterTable
ALTER TABLE "process_transfers" ADD COLUMN     "valuePerPiece" DECIMAL(14,4),
ADD COLUMN     "valueSource" TEXT,
ADD COLUMN     "valueTypedById" TEXT,
ADD COLUMN     "valueApprovedById" TEXT,
ADD COLUMN     "valueApprovedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "job_work_charges" ADD COLUMN     "wipEventId" TEXT;

-- AlterTable
ALTER TABLE "job_work_proposals" ADD COLUMN     "wipEventId" TEXT,
ADD COLUMN     "itemId" TEXT,
ADD COLUMN     "sizeId" TEXT;

-- CreateIndex
CREATE INDEX "job_work_charges_wipEventId_idx" ON "job_work_charges"("wipEventId");

-- CreateIndex
CREATE INDEX "job_work_proposals_wipEventId_idx" ON "job_work_proposals"("wipEventId");

-- AddForeignKey
ALTER TABLE "process_transfers" ADD CONSTRAINT "process_transfers_valueTypedById_fkey" FOREIGN KEY ("valueTypedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "process_transfers" ADD CONSTRAINT "process_transfers_valueApprovedById_fkey" FOREIGN KEY ("valueApprovedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_charges" ADD CONSTRAINT "job_work_charges_wipEventId_fkey" FOREIGN KEY ("wipEventId") REFERENCES "wip_events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_proposals" ADD CONSTRAINT "job_work_proposals_wipEventId_fkey" FOREIGN KEY ("wipEventId") REFERENCES "wip_events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_proposals" ADD CONSTRAINT "job_work_proposals_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_proposals" ADD CONSTRAINT "job_work_proposals_sizeId_fkey" FOREIGN KEY ("sizeId") REFERENCES "sizes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
