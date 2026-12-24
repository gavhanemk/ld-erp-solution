-- A bundle's sticker confirmed by a scan once stuck on (Step 1 of the after-cutting work, 24 Dec 2026): only a
-- confirmed bundle is sent on. confirmedHow is SCANNED, or EXISTING for bundles on the floor before confirming
-- began (marked once by tools/confirm-existing-bundles.ts, on the owner's word on live). Adds only: three nullable
-- columns. Safe to apply before the code that uses it.

-- AlterTable
ALTER TABLE "production_bundles" ADD COLUMN     "confirmedAt" TIMESTAMP(3),
ADD COLUMN     "confirmedById" TEXT,
ADD COLUMN     "confirmedHow" TEXT;
