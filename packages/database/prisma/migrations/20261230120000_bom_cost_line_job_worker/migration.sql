-- A BOM's Job Work row names its process and its job worker, or is the one Complete outsource row (30 Dec 2026, the
-- owner: "if Job Work is selected, show a Supplier dropdown containing vendors who perform job work for us"; complete
-- outsource is every production stage, our Final QC and Packing stay with us). Adds only: two empty columns and a
-- flag that starts false, so every saved BOM reads as before. Safe to apply before the code.

-- AlterTable
ALTER TABLE "bom_cost_lines" ADD COLUMN     "completeOutsource" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "operationId" TEXT,
ADD COLUMN     "supplierId" TEXT;

-- CreateIndex
CREATE INDEX "bom_cost_lines_supplierId_idx" ON "bom_cost_lines"("supplierId");

-- AddForeignKey
ALTER TABLE "bom_cost_lines" ADD CONSTRAINT "bom_cost_lines_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "operations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bom_cost_lines" ADD CONSTRAINT "bom_cost_lines_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
