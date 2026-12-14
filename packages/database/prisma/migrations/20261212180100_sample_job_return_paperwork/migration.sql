-- Sample job work, received like Job Work Out (owner, 12 Dec 2026): a receipt
-- keeps the job worker's paperwork as Job Work Out's does — their challan date,
-- the vehicle, the LR number and their e-way bill — and, for an unregistered
-- unit with no paper, why there is none. Adds columns only; receipts already
-- recorded keep them empty.
ALTER TABLE "sample_job_returns"
ADD COLUMN "theirChallanDate" TIMESTAMP(3),
ADD COLUMN "noDocumentReason" TEXT,
ADD COLUMN "vehicleNo" TEXT,
ADD COLUMN "lrNumber" TEXT,
ADD COLUMN "eWayBillNo" TEXT;
