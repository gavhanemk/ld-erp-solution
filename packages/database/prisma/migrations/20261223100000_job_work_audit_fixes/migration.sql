-- Job Work Out audit fixes (owner, 23 Dec 2026).
--
-- Embroidery priced per 1,000 stitches: a new rate basis, and the stitches in one
-- piece on the order line. Washing priced per kg of pieces: the weight of what came
-- back, on the receipt line. Pieces rejected at Receive back (orders with no
-- inspection): why, and who pays. Floor challans to an outside unit: transport, the
-- e-way bill and its check, and the date the lot is due back, as store challans have.
--
-- Additive only: one enum value, nullable columns and one foreign key.
-- Existing rows read empty. Safe to apply before the code that uses it.

ALTER TYPE "RateBasis" ADD VALUE IF NOT EXISTS 'PER_1000_STITCHES';

ALTER TABLE "job_work_order_lines" ADD COLUMN "stitchesPerPiece" INTEGER;

ALTER TABLE "job_work_return_lines" ADD COLUMN "rejectReasonId" TEXT;
ALTER TABLE "job_work_return_lines" ADD COLUMN "rejectPaidBy" "LossPaidBy";
ALTER TABLE "job_work_return_lines" ADD COLUMN "weightKg" DECIMAL(12,3);
ALTER TABLE "job_work_return_lines" ADD CONSTRAINT "job_work_return_lines_rejectReasonId_fkey" FOREIGN KEY ("rejectReasonId") REFERENCES "loss_reasons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "process_transfers" ADD COLUMN "transporter" TEXT;
ALTER TABLE "process_transfers" ADD COLUMN "lrNumber" TEXT;
ALTER TABLE "process_transfers" ADD COLUMN "lrDate" TIMESTAMP(3);
ALTER TABLE "process_transfers" ADD COLUMN "eWayBillNo" TEXT;
ALTER TABLE "process_transfers" ADD COLUMN "eWayBillDate" TIMESTAMP(3);
ALTER TABLE "process_transfers" ADD COLUMN "eWayRequired" BOOLEAN;
ALTER TABLE "process_transfers" ADD COLUMN "eWayReason" TEXT;
ALTER TABLE "process_transfers" ADD COLUMN "expectedBackOn" TIMESTAMP(3);
