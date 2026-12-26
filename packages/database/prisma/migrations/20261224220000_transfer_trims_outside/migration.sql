-- Trims to an outside unit on the job-work challan (24 Dec 2026): each trim's value a unit, and each settlement kept, dated,
-- with the unit's challan number (ITC-04). Adds only: one nullable column and one new table. Safe to apply before the code.

-- AlterTable
ALTER TABLE "process_transfer_trims" ADD COLUMN "valuePerUnit" DECIMAL(12,4);

-- CreateTable
CREATE TABLE "process_transfer_trim_settles" (
    "id" TEXT NOT NULL,
    "trimId" TEXT NOT NULL,
    "usedQty" DECIMAL(12,3) NOT NULL DEFAULT 0,
    "returnedQty" DECIMAL(12,3) NOT NULL DEFAULT 0,
    "damagedQty" DECIMAL(12,3) NOT NULL DEFAULT 0,
    "shortQty" DECIMAL(12,3) NOT NULL DEFAULT 0,
    "theirChallanNo" TEXT,
    "settledOn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "floorReturnNo" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "process_transfer_trim_settles_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "process_transfer_trim_settles_trimId_idx" ON "process_transfer_trim_settles"("trimId");

-- CreateIndex
CREATE INDEX "process_transfer_trim_settles_settledOn_idx" ON "process_transfer_trim_settles"("settledOn");

-- AddForeignKey
ALTER TABLE "process_transfer_trim_settles" ADD CONSTRAINT "process_transfer_trim_settles_trimId_fkey" FOREIGN KEY ("trimId") REFERENCES "process_transfer_trims"("id") ON DELETE CASCADE ON UPDATE CASCADE;
