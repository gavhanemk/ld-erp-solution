-- Job Work Out, Phase 3 review (docs/15 §14, item 2): of the process loss on a
-- receipt line, what is above the order's allowed loss % — "excess loss", for
-- the job worker's bill in Phase 4. Only the loss within the allowance goes to
-- ITC-04's losses and wastes. Adds one column; every existing line reads 0.

-- AlterTable
ALTER TABLE "job_work_return_lines" ADD COLUMN "excessLossQty" DECIMAL(10,3) NOT NULL DEFAULT 0;
