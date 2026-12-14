-- Sample job work, sent like Job Work Out (owner, 12 Dec 2026): a sample's
-- challan carries the same dispatch details as a Job Work Out challan —
-- transporter, LR number and date, and the e-way bill — with whether an e-way
-- bill was needed and why, worked out at Send out and frozen (eWayFor, R12).
-- Adds columns only; challans already made keep them empty.
ALTER TABLE "sample_job_works"
ADD COLUMN "transporter" TEXT,
ADD COLUMN "lrNumber" TEXT,
ADD COLUMN "lrDate" TIMESTAMP(3),
ADD COLUMN "eWayBillNo" TEXT,
ADD COLUMN "eWayBillDate" TIMESTAMP(3),
ADD COLUMN "eWayRequired" BOOLEAN,
ADD COLUMN "eWayReason" TEXT;
