-- A sales order line's job worker and job work charge per piece (31 Dec 2026, the owner: "if Job Work Charges and Job
-- Worker Name are entered/selected in BOM, automatically pre-fill both fields in SO and MO forms; keep both editable").
-- Adds only: two empty columns, so every saved order reads as before (empty = as the BOM says). Safe to apply before
-- the code.

-- AlterTable
ALTER TABLE "sales_order_lines" ADD COLUMN     "jobWorkRate" DECIMAL(12,2),
ADD COLUMN     "jobWorkerId" TEXT;

-- CreateIndex
CREATE INDEX "sales_order_lines_jobWorkerId_idx" ON "sales_order_lines"("jobWorkerId");

-- AddForeignKey
ALTER TABLE "sales_order_lines" ADD CONSTRAINT "sales_order_lines_jobWorkerId_fkey" FOREIGN KEY ("jobWorkerId") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
