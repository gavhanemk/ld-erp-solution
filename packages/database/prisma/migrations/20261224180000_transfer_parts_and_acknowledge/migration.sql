-- Step 2 of the after-cutting work (24 Dec 2026): "Parts sent" on a send, and an outside contractor's
-- acknowledgement of a challan (who confirmed, when, who signed, how, an optional photo, and the count of each
-- bundle). Adds only: nullable columns. Safe to apply before the code that uses it.

-- AlterTable
ALTER TABLE "process_transfers" ADD COLUMN     "partsSent" TEXT,
ADD COLUMN     "acknowledgedAt" TIMESTAMP(3),
ADD COLUMN     "acknowledgedById" TEXT,
ADD COLUMN     "acknowledgedName" TEXT,
ADD COLUMN     "acknowledgedHow" TEXT,
ADD COLUMN     "acknowledgedPhoto" TEXT;

-- AlterTable
ALTER TABLE "process_transfer_lines" ADD COLUMN     "acknowledgedQty" INTEGER;
