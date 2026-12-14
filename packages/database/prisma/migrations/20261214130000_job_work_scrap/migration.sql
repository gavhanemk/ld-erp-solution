-- Job Work Out Phase 7 (docs/15 §18): what became of a receipt's process loss —
-- back as scrap into a scrap store, or sold at the job worker's unit (R51,
-- section 143(5)); sold on our own invoice, it is ITC-04 Table 5C. A new table;
-- nothing existing is changed.

-- CreateEnum
CREATE TYPE "JobWorkScrapDisposal" AS ENUM ('SCRAP_BACK', 'SOLD_BY_JOB_WORKER', 'SOLD_BY_US');

-- CreateTable
CREATE TABLE "job_work_scrap" (
    "id" TEXT NOT NULL,
    "returnLineId" TEXT NOT NULL,
    "disposal" "JobWorkScrapDisposal" NOT NULL,
    "qty" DECIMAL(12,3) NOT NULL,
    "scrapItemId" TEXT,
    "scrapQty" DECIMAL(12,3),
    "warehouseId" TEXT,
    "invoiceNo" TEXT,
    "invoiceDate" TIMESTAMP(3),
    "value" DECIMAL(12,2),
    "notes" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelledAt" TIMESTAMP(3),
    "cancelledById" TEXT,
    "cancelReason" TEXT,

    CONSTRAINT "job_work_scrap_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "job_work_scrap_returnLineId_idx" ON "job_work_scrap"("returnLineId");

-- CreateIndex
CREATE INDEX "job_work_scrap_disposal_invoiceDate_idx" ON "job_work_scrap"("disposal", "invoiceDate");

-- AddForeignKey
ALTER TABLE "job_work_scrap" ADD CONSTRAINT "job_work_scrap_returnLineId_fkey" FOREIGN KEY ("returnLineId") REFERENCES "job_work_return_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_scrap" ADD CONSTRAINT "job_work_scrap_scrapItemId_fkey" FOREIGN KEY ("scrapItemId") REFERENCES "items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_scrap" ADD CONSTRAINT "job_work_scrap_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_scrap" ADD CONSTRAINT "job_work_scrap_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_scrap" ADD CONSTRAINT "job_work_scrap_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
