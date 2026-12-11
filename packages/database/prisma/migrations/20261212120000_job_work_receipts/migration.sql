-- Job Work Out, Phase 3 (docs/15-job-work-out.md §5.2, §14): receiving back,
-- inspection and rework. Adds columns and tables only; every existing row keeps
-- working (an old receipt line needs no inspection, and its job worker is filled
-- from its challan). A receipt keeps its challan (one receipt per challan; a
-- receipt by job worker across several challans is saved as one per challan).

-- CreateEnum
CREATE TYPE "InspectionStatus" AS ENUM ('TO_INSPECT', 'INSPECTED', 'NOT_REQUIRED');

-- CreateEnum
CREATE TYPE "JobWorkRejectReason" AS ENUM ('WORKMANSHIP', 'OUR_MATERIAL', 'OTHER');

-- AlterTable: the receipt names its job worker, and why an unregistered one sent no paper (R21).
ALTER TABLE "job_work_returns" ADD COLUMN "jobWorkerId" TEXT,
ADD COLUMN "noDocumentReason" TEXT;

UPDATE "job_work_returns" r SET "jobWorkerId" = c."jobWorkerId"
FROM "job_work_challans" c WHERE c.id = r."challanId";

-- AlterTable: each receipt line's order line, what their challan said, input back unworked,
-- actual use typed with a reason, its value per unit, and whether it waits for inspection (R22, R25).
ALTER TABLE "job_work_return_lines" ADD COLUMN "orderLineId" TEXT,
ADD COLUMN "theirQty" DECIMAL(10,3),
ADD COLUMN "unworkedQty" DECIMAL(10,3) NOT NULL DEFAULT 0,
ADD COLUMN "actualUseReason" TEXT,
ADD COLUMN "valuePerUnit" DECIMAL(14,4),
ADD COLUMN "inspectionStatus" "InspectionStatus" NOT NULL DEFAULT 'NOT_REQUIRED';

-- CreateTable
CREATE TABLE "job_work_inspections" (
    "id" TEXT NOT NULL,
    "inspectionNumber" TEXT NOT NULL,
    "returnId" TEXT NOT NULL,
    "inspectionDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "inspectorId" TEXT NOT NULL,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelledAt" TIMESTAMP(3),
    "cancelledById" TEXT,
    "cancelReason" TEXT,

    CONSTRAINT "job_work_inspections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_work_inspection_lines" (
    "id" TEXT NOT NULL,
    "inspectionId" TEXT NOT NULL,
    "returnLineId" TEXT NOT NULL,
    "inspectedQty" DECIMAL(10,3) NOT NULL,
    "passedQty" DECIMAL(10,3) NOT NULL DEFAULT 0,
    "reworkQty" DECIMAL(10,3) NOT NULL DEFAULT 0,
    "rejectedQty" DECIMAL(10,3) NOT NULL DEFAULT 0,
    "rejectReason" "JobWorkRejectReason",
    "rejectNote" TEXT,
    "damagedQty" DECIMAL(10,3) NOT NULL DEFAULT 0,
    "bGradeQty" DECIMAL(10,3) NOT NULL DEFAULT 0,
    "checks" JSONB,
    "passedWarehouseId" TEXT,

    CONSTRAINT "job_work_inspection_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "job_work_inspections_inspectionNumber_key" ON "job_work_inspections"("inspectionNumber");

-- CreateIndex
CREATE INDEX "job_work_inspections_returnId_idx" ON "job_work_inspections"("returnId");

-- CreateIndex
CREATE INDEX "job_work_inspection_lines_returnLineId_idx" ON "job_work_inspection_lines"("returnLineId");

-- CreateIndex
CREATE INDEX "job_work_returns_jobWorkerId_idx" ON "job_work_returns"("jobWorkerId");

-- CreateIndex
CREATE INDEX "job_work_return_lines_orderLineId_idx" ON "job_work_return_lines"("orderLineId");

-- AddForeignKey
ALTER TABLE "job_work_returns" ADD CONSTRAINT "job_work_returns_jobWorkerId_fkey" FOREIGN KEY ("jobWorkerId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_return_lines" ADD CONSTRAINT "job_work_return_lines_orderLineId_fkey" FOREIGN KEY ("orderLineId") REFERENCES "job_work_order_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_inspections" ADD CONSTRAINT "job_work_inspections_returnId_fkey" FOREIGN KEY ("returnId") REFERENCES "job_work_returns"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_inspections" ADD CONSTRAINT "job_work_inspections_inspectorId_fkey" FOREIGN KEY ("inspectorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_inspections" ADD CONSTRAINT "job_work_inspections_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_inspection_lines" ADD CONSTRAINT "job_work_inspection_lines_inspectionId_fkey" FOREIGN KEY ("inspectionId") REFERENCES "job_work_inspections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_inspection_lines" ADD CONSTRAINT "job_work_inspection_lines_returnLineId_fkey" FOREIGN KEY ("returnLineId") REFERENCES "job_work_return_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_inspection_lines" ADD CONSTRAINT "job_work_inspection_lines_passedWarehouseId_fkey" FOREIGN KEY ("passedWarehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The inspection's own series (JWQ-2627-0001), for every company that has none.
INSERT INTO number_series (id, "companyId", "docType", prefix, separator, "financialYear", "lastNumber", padding, "isActive")
SELECT 'jwq-series-' || md5(c.id), c.id, 'JWQ', 'JWQ', '-', COALESCE(c."currentFY", ''), 0, 4, true
FROM company c
WHERE NOT EXISTS (SELECT 1 FROM number_series n WHERE n."companyId" = c.id AND n."docType" = 'JWQ');
