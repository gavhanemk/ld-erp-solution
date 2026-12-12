-- Job Work Out, Phase 3 review (owner's answers, 12 Dec 2026): pieces damaged at
-- the job worker and not returned, on Receive back, name a reason from the Loss
-- Reasons master (loss_reasons, shared with sticker tracking) and record who
-- pays, copied from the reason when saved — as inspection does. Adds columns
-- only; existing lines keep no reason.
--
-- Needs sticker tracking Phase 2's migrations (20261212110000, 20261212110100)
-- first: loss_reasons and "LossPaidBy" come from them.

-- AlterTable
ALTER TABLE "job_work_return_lines" ADD COLUMN "damagedReasonId" TEXT,
ADD COLUMN "damagedPaidBy" "LossPaidBy";

-- CreateIndex
CREATE INDEX "job_work_return_lines_damagedReasonId_idx" ON "job_work_return_lines"("damagedReasonId");

-- AddForeignKey
ALTER TABLE "job_work_return_lines" ADD CONSTRAINT "job_work_return_lines_damagedReasonId_fkey" FOREIGN KEY ("damagedReasonId") REFERENCES "loss_reasons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
