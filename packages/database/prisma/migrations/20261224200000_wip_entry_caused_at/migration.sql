-- Step 5 of the after-cutting work (24 Dec 2026, audit G15): a rejection at a check keeps the earlier stage that caused it.
-- Adds only: one nullable column. Safe to apply before the code that uses it; old rejections read "Not recorded".

-- AlterTable
ALTER TABLE "wip_entries" ADD COLUMN "causedAtStepId" TEXT;
