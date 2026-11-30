-- Job work, phase 3 (29 Nov 2026): material sent on straight from one job
-- worker to another (which earlier challan lines it settles), and the job
-- worker's processing bill linked to its challan. New columns and one new
-- table only; nothing existing changes.

-- AlterTable
ALTER TABLE "job_work_challans" ADD COLUMN "fromJobWorkerId" TEXT;

-- AlterTable
ALTER TABLE "purchase_invoices" ADD COLUMN "jobWorkChallanId" TEXT;

-- CreateTable
CREATE TABLE "job_work_challan_sources" (
    "id" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "parentLineId" TEXT NOT NULL,
    "qty" DECIMAL(10,3) NOT NULL,

    CONSTRAINT "job_work_challan_sources_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "job_work_challan_sources_lineId_idx" ON "job_work_challan_sources"("lineId");

-- CreateIndex
CREATE INDEX "job_work_challan_sources_parentLineId_idx" ON "job_work_challan_sources"("parentLineId");

-- AddForeignKey
ALTER TABLE "job_work_challans" ADD CONSTRAINT "job_work_challans_fromJobWorkerId_fkey" FOREIGN KEY ("fromJobWorkerId") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_invoices" ADD CONSTRAINT "purchase_invoices_jobWorkChallanId_fkey" FOREIGN KEY ("jobWorkChallanId") REFERENCES "job_work_challans"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_challan_sources" ADD CONSTRAINT "job_work_challan_sources_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "job_work_challan_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_challan_sources" ADD CONSTRAINT "job_work_challan_sources_parentLineId_fkey" FOREIGN KEY ("parentLineId") REFERENCES "job_work_challan_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
