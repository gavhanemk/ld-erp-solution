-- Job work Part 4 (31 Dec 2026): garments back from a complete outsource, by colour and size, held at Incoming QC and
-- then put onto the floor (a new floor event, JOB_WORK_IN); their cutting record says it was made outside. New table,
-- new enum value and a column with a default: every saved record reads as before. Safe to apply before the code.

-- AlterEnum
ALTER TYPE "WipEventType" ADD VALUE 'JOB_WORK_IN';

-- AlterTable
ALTER TABLE "cutting_orders" ADD COLUMN     "madeOutside" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "job_work_pieces_lines" (
    "id" TEXT NOT NULL,
    "returnId" TEXT NOT NULL,
    "moId" TEXT NOT NULL,
    "moLineId" TEXT NOT NULL,
    "sizeId" TEXT,
    "receivedQty" INTEGER NOT NULL,
    "theirQty" INTEGER,
    "inspectionStatus" "InspectionStatus" NOT NULL DEFAULT 'TO_INSPECT',
    "passedQty" INTEGER NOT NULL DEFAULT 0,
    "bGradeQty" INTEGER NOT NULL DEFAULT 0,
    "reworkQty" INTEGER NOT NULL DEFAULT 0,
    "rejectedQty" INTEGER NOT NULL DEFAULT 0,
    "rejectReasonId" TEXT,
    "damagedQty" INTEGER NOT NULL DEFAULT 0,
    "damagedReasonId" TEXT,
    "inspectedAt" TIMESTAMP(3),
    "inspectedById" TEXT,
    "bundleId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "job_work_pieces_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "job_work_pieces_lines_bundleId_key" ON "job_work_pieces_lines"("bundleId");

-- CreateIndex
CREATE INDEX "job_work_pieces_lines_returnId_idx" ON "job_work_pieces_lines"("returnId");

-- CreateIndex
CREATE INDEX "job_work_pieces_lines_moId_idx" ON "job_work_pieces_lines"("moId");

-- AddForeignKey
ALTER TABLE "job_work_pieces_lines" ADD CONSTRAINT "job_work_pieces_lines_returnId_fkey" FOREIGN KEY ("returnId") REFERENCES "job_work_returns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_pieces_lines" ADD CONSTRAINT "job_work_pieces_lines_moId_fkey" FOREIGN KEY ("moId") REFERENCES "manufacturing_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_pieces_lines" ADD CONSTRAINT "job_work_pieces_lines_moLineId_fkey" FOREIGN KEY ("moLineId") REFERENCES "mo_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_pieces_lines" ADD CONSTRAINT "job_work_pieces_lines_sizeId_fkey" FOREIGN KEY ("sizeId") REFERENCES "sizes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_pieces_lines" ADD CONSTRAINT "job_work_pieces_lines_rejectReasonId_fkey" FOREIGN KEY ("rejectReasonId") REFERENCES "loss_reasons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_pieces_lines" ADD CONSTRAINT "job_work_pieces_lines_damagedReasonId_fkey" FOREIGN KEY ("damagedReasonId") REFERENCES "loss_reasons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_pieces_lines" ADD CONSTRAINT "job_work_pieces_lines_inspectedById_fkey" FOREIGN KEY ("inspectedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_pieces_lines" ADD CONSTRAINT "job_work_pieces_lines_bundleId_fkey" FOREIGN KEY ("bundleId") REFERENCES "production_bundles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Receipt lines (Part 4): a count taken in a pack (the pack and what one held), and why their challan said more than
-- was counted. All empty on every saved receipt, so each reads as before.

-- AlterTable
ALTER TABLE "job_work_return_lines" ADD COLUMN     "uomId" TEXT,
ADD COLUMN     "uomFactor" DECIMAL(12,4),
ADD COLUMN     "shortReasonId" TEXT;

-- AlterTable
ALTER TABLE "job_work_pieces_lines" ADD COLUMN     "shortReasonId" TEXT;

-- AddForeignKey
ALTER TABLE "job_work_return_lines" ADD CONSTRAINT "job_work_return_lines_uomId_fkey" FOREIGN KEY ("uomId") REFERENCES "uom"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_return_lines" ADD CONSTRAINT "job_work_return_lines_shortReasonId_fkey" FOREIGN KEY ("shortReasonId") REFERENCES "loss_reasons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_pieces_lines" ADD CONSTRAINT "job_work_pieces_lines_shortReasonId_fkey" FOREIGN KEY ("shortReasonId") REFERENCES "loss_reasons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
