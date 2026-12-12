-- Job Work Out, Phase 2 (docs/15-job-work-out.md §5.2): a challan goes out on a
-- job work order. Adds columns only; every existing row keeps working (an old
-- challan has no order, purpose FRESH, and its e-way check unknown).

-- CreateEnum
CREATE TYPE "JobWorkChallanPurpose" AS ENUM ('FRESH', 'REWORK');

-- AlterTable: the order a challan goes out on, why it went, and its e-way check, frozen at save (R12).
ALTER TABLE "job_work_challans" ADD COLUMN "orderId" TEXT,
ADD COLUMN "purpose" "JobWorkChallanPurpose" NOT NULL DEFAULT 'FRESH',
ADD COLUMN "reworkOfReturnId" TEXT,
ADD COLUMN "eWayRequired" BOOLEAN,
ADD COLUMN "eWayReason" TEXT;

-- AlterTable: the order line each challan line sends, and its rework round (0 = fresh).
ALTER TABLE "job_work_challan_lines" ADD COLUMN "orderLineId" TEXT,
ADD COLUMN "reworkRound" INTEGER NOT NULL DEFAULT 0;

-- AlterTable: moulds, dies, screens and frames have no section 143 deadline (R11).
ALTER TABLE "items" ADD COLUMN "isToolOrDie" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "job_work_challans_orderId_idx" ON "job_work_challans"("orderId");

-- CreateIndex
CREATE INDEX "job_work_challan_lines_orderLineId_idx" ON "job_work_challan_lines"("orderLineId");

-- AddForeignKey
ALTER TABLE "job_work_challans" ADD CONSTRAINT "job_work_challans_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "job_work_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_challans" ADD CONSTRAINT "job_work_challans_reworkOfReturnId_fkey" FOREIGN KEY ("reworkOfReturnId") REFERENCES "job_work_returns"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_challan_lines" ADD CONSTRAINT "job_work_challan_lines_orderLineId_fkey" FOREIGN KEY ("orderLineId") REFERENCES "job_work_order_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
