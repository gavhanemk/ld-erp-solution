-- Job Work Out, Phase 3 review (docs/15 §14, item 1): rejects and damage at a
-- job work inspection name a reason from the Loss Reasons master (loss_reasons,
-- docs/16 R33 — shared with sticker tracking, not a second list) and record who
-- pays, copied from the reason when saved. Replaces Phase 3's fixed reject
-- reasons (WORKMANSHIP / OUR_MATERIAL / OTHER).
--
-- Needs the sticker tracking Phase 2 migrations (20261212110000, 20261212110100)
-- first: loss_reasons and "LossPaidBy" come from them.
--
-- No reason rows are written here: on live the owner enters them in
-- Masters → Loss Reasons.

-- AlterTable
ALTER TABLE "job_work_inspection_lines" ADD COLUMN "rejectReasonId" TEXT,
ADD COLUMN "rejectPaidBy" "LossPaidBy",
ADD COLUMN "damagedReasonId" TEXT,
ADD COLUMN "damagedPaidBy" "LossPaidBy";

-- Lines from before (test copies only; Phase 3 is not on live): who pays, from the
-- old fixed reason — the job worker for workmanship, us otherwise — and the old
-- reason kept in words in the note.
UPDATE "job_work_inspection_lines"
SET "rejectPaidBy" = CASE "rejectReason"::text WHEN 'WORKMANSHIP' THEN 'VENDOR'::"LossPaidBy" ELSE 'US'::"LossPaidBy" END,
    "rejectNote" = concat_ws(' · ', CASE "rejectReason"::text WHEN 'WORKMANSHIP' THEN 'Workmanship' WHEN 'OUR_MATERIAL' THEN 'Our material' ELSE 'Other' END, NULLIF("rejectNote", ''))
WHERE "rejectReason" IS NOT NULL;

-- AlterTable
ALTER TABLE "job_work_inspection_lines" DROP COLUMN "rejectReason";

-- DropEnum
DROP TYPE "JobWorkRejectReason";

-- CreateIndex
CREATE INDEX "job_work_inspection_lines_rejectReasonId_idx" ON "job_work_inspection_lines"("rejectReasonId");

-- CreateIndex
CREATE INDEX "job_work_inspection_lines_damagedReasonId_idx" ON "job_work_inspection_lines"("damagedReasonId");

-- AddForeignKey
ALTER TABLE "job_work_inspection_lines" ADD CONSTRAINT "job_work_inspection_lines_rejectReasonId_fkey" FOREIGN KEY ("rejectReasonId") REFERENCES "loss_reasons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_inspection_lines" ADD CONSTRAINT "job_work_inspection_lines_damagedReasonId_fkey" FOREIGN KEY ("damagedReasonId") REFERENCES "loss_reasons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
