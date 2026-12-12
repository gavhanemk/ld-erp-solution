-- Job Work Out, Phase 3 review (owner's answers, 12 Dec 2026): what a receipt
-- line's excess loss was worth when it came back — the quantity at the rate the
-- input left the job worker's floor — frozen on the line, so Phase 4's debit
-- note charges this figure. Shown on the receipt and, per job worker, in the
-- job work pending report. Adds one column; every existing line reads 0.

-- AlterTable
ALTER TABLE "job_work_return_lines" ADD COLUMN "excessLossValue" DECIMAL(14,2) NOT NULL DEFAULT 0;
