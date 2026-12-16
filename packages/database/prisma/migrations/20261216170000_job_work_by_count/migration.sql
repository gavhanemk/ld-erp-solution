-- Rolls back from a job worker by count (owner, 16 Dec 2026; docs/15 §24 B11):
-- when a roll's sticker cannot be read — torn or missing, re-rolled or joined at
-- the job worker, or which roll it is cannot be told — it is received by count
-- and given a new sticker. How much of a receipt line came back that way, and
-- the clerk's one reason, are kept as figures, so the share received by count
-- can be reported per job worker and process.
--
-- Additive only: two columns with defaults and a new enum. Existing receipt
-- lines read 0 and no reason. Safe to apply before the code that uses it.

CREATE TYPE "JobWorkByCountReason" AS ENUM ('TORN_OR_MISSING', 'REROLLED_OR_JOINED', 'CANT_TELL');

ALTER TABLE "job_work_return_lines" ADD COLUMN "byCountQty" DECIMAL(10,3) NOT NULL DEFAULT 0;
ALTER TABLE "job_work_return_lines" ADD COLUMN "byCountReason" "JobWorkByCountReason";
