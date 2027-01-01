-- Job work Part 5 (31 Dec 2026): settle an order's job work. A Service Purchase Order behind each MO's job work order;
-- a settlement receipt books the material the pieces back used (usedQty), what was consumed beyond the allowance and
-- what is short; garments through Incoming QC earn the job worker's charge; a customer's leftover going back names
-- its MO and the job work receipt it came back on. New nullable columns and columns with defaults only: every saved
-- record reads as before. Safe to apply before the code.

-- AlterTable
ALTER TABLE "job_work_orders" ADD COLUMN "servicePoId" TEXT;

-- AlterTable
ALTER TABLE "job_work_returns" ADD COLUMN "settlement" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "job_work_return_lines" ADD COLUMN "usedQty" DECIMAL(10,3) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "job_work_charges" ADD COLUMN "piecesLineId" TEXT;

-- AlterTable
ALTER TABLE "job_work_proposals" ADD COLUMN "piecesLineId" TEXT;

-- AlterTable
ALTER TABLE "customer_material_returns" ADD COLUMN "moId" TEXT,
ADD COLUMN "jobWorkReturnId" TEXT;

-- CreateIndex
CREATE INDEX "job_work_orders_servicePoId_idx" ON "job_work_orders"("servicePoId");

-- CreateIndex
CREATE INDEX "customer_material_returns_moId_idx" ON "customer_material_returns"("moId");

-- AddForeignKey
ALTER TABLE "job_work_orders" ADD CONSTRAINT "job_work_orders_servicePoId_fkey" FOREIGN KEY ("servicePoId") REFERENCES "purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_charges" ADD CONSTRAINT "job_work_charges_piecesLineId_fkey" FOREIGN KEY ("piecesLineId") REFERENCES "job_work_pieces_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_proposals" ADD CONSTRAINT "job_work_proposals_piecesLineId_fkey" FOREIGN KEY ("piecesLineId") REFERENCES "job_work_pieces_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_material_returns" ADD CONSTRAINT "customer_material_returns_moId_fkey" FOREIGN KEY ("moId") REFERENCES "manufacturing_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_material_returns" ADD CONSTRAINT "customer_material_returns_jobWorkReturnId_fkey" FOREIGN KEY ("jobWorkReturnId") REFERENCES "job_work_returns"("id") ON DELETE SET NULL ON UPDATE CASCADE;
