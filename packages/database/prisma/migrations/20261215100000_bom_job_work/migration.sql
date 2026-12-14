-- Job work as its own line of a BOM's costing (owner, 14 Dec 2026): an
-- outside process (kaj button, embroidery, washing…) at its rate per piece,
-- apart from labour, so the estimate shows job work on its own.
--
-- Additive only: a new kind of costing row, and the BOM's total of those rows
-- for one piece (as labourCost is of its LABOUR rows). Existing BOMs keep what
-- they have — an outside process entered as labour stays labour until the BOM
-- is next revised. Safe to apply before the code that uses it.

ALTER TYPE "BOMCostKind" ADD VALUE IF NOT EXISTS 'JOB_WORK';

ALTER TABLE "bom" ADD COLUMN "jobWorkCost" DECIMAL(10,2);
