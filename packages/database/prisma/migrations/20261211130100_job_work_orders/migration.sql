-- Job Work Out, Phase 1 (docs/15-job-work-out.md §5.2): the one job work order
-- for both paths, its lines, the rate card, and the masters' job work fields.
--
-- All additive, and safe for the code already running: the new columns are
-- empty or have defaults, and the three that stop being required (moId, stepId,
-- rate on job_work_orders) are always filled by the floor's code today. Every
-- existing order is a floor order, so `source` defaults to FLOOR. Their status
-- stays OPEN until the floor joins (Phase 5).

-- AlterTable
ALTER TABLE "suppliers" ADD COLUMN     "isJobWorker" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "msmeCategory" "MsmeCategory",
ADD COLUMN     "msmeWrittenAgreement" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "warehouses" ADD COLUMN     "distanceKm" DECIMAL(7,1),
ADD COLUMN     "jobWorkerId" TEXT;

-- AlterTable
ALTER TABLE "operations" ADD COLUMN     "defaultLossNormPct" DECIMAL(5,2),
ADD COLUMN     "defaultRateBasis" "RateBasis" NOT NULL DEFAULT 'PER_PIECE',
ADD COLUMN     "inspectionChecks" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "inspectionRequired" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "jobWorkExpenseItemId" TEXT,
ADD COLUMN     "jobWorkMode" "JobWorkMode" NOT NULL DEFAULT 'SAME_ITEM',
ADD COLUMN     "jobWorkSac" TEXT;

-- AlterTable
ALTER TABLE "job_work_orders" ADD COLUMN     "cancelReason" TEXT,
ADD COLUMN     "cancelledAt" TIMESTAMP(3),
ADD COLUMN     "cancelledById" TEXT,
ADD COLUMN     "closeReason" TEXT,
ADD COLUMN     "closedById" TEXT,
ADD COLUMN     "completedAt" TIMESTAMP(3),
ADD COLUMN     "inspectionRequired" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "isLegacy" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "lossNormPct" DECIMAL(5,2) NOT NULL DEFAULT 0,
ADD COLUMN     "mode" "JobWorkMode" NOT NULL DEFAULT 'SAME_ITEM',
ADD COLUMN     "operationId" TEXT,
ADD COLUMN     "rateBasis" "RateBasis" NOT NULL DEFAULT 'PER_PIECE',
ADD COLUMN     "rateCardId" TEXT,
ADD COLUMN     "rateSource" TEXT,
ADD COLUMN     "releasedAt" TIMESTAMP(3),
ADD COLUMN     "releasedById" TEXT,
ADD COLUMN     "soId" TEXT,
ADD COLUMN     "source" "JobWorkSource" NOT NULL DEFAULT 'FLOOR',
ALTER COLUMN "moId" DROP NOT NULL,
ALTER COLUMN "stepId" DROP NOT NULL,
ALTER COLUMN "rate" DROP NOT NULL;

-- CreateTable
CREATE TABLE "job_work_order_lines" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "inputItemId" TEXT NOT NULL,
    "inputSizeId" TEXT,
    "ownership" "StockOwnership" NOT NULL DEFAULT 'OWNED',
    "ownerCustomerId" TEXT,
    "plannedQty" DECIMAL(12,3) NOT NULL,
    "outputItemId" TEXT NOT NULL,
    "outputSizeId" TEXT,
    "yieldPerInput" DECIMAL(12,6) NOT NULL DEFAULT 1,
    "expectedOutputQty" DECIMAL(12,3) NOT NULL,
    "rateOverride" DECIMAL(10,2),
    "notes" TEXT,

    CONSTRAINT "job_work_order_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_work_rates" (
    "id" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "jobWorkerId" TEXT,
    "styleId" TEXT,
    "itemCategoryId" TEXT,
    "basis" "RateBasis" NOT NULL,
    "rate" DECIMAL(10,2) NOT NULL,
    "lossNormPct" DECIMAL(5,2),
    "turnaroundDays" INTEGER,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "job_work_rates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "job_work_order_lines_inputItemId_idx" ON "job_work_order_lines"("inputItemId");

-- CreateIndex
CREATE UNIQUE INDEX "job_work_order_lines_orderId_lineNo_key" ON "job_work_order_lines"("orderId", "lineNo");

-- CreateIndex
CREATE INDEX "job_work_rates_operationId_isActive_idx" ON "job_work_rates"("operationId", "isActive");

-- CreateIndex
CREATE INDEX "job_work_rates_jobWorkerId_idx" ON "job_work_rates"("jobWorkerId");

-- CreateIndex
CREATE INDEX "warehouses_jobWorkerId_idx" ON "warehouses"("jobWorkerId");

-- CreateIndex
CREATE INDEX "job_work_orders_source_status_idx" ON "job_work_orders"("source", "status");

-- AddForeignKey
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_jobWorkerId_fkey" FOREIGN KEY ("jobWorkerId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "operations" ADD CONSTRAINT "operations_jobWorkExpenseItemId_fkey" FOREIGN KEY ("jobWorkExpenseItemId") REFERENCES "items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_orders" ADD CONSTRAINT "job_work_orders_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "operations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_orders" ADD CONSTRAINT "job_work_orders_soId_fkey" FOREIGN KEY ("soId") REFERENCES "sales_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_orders" ADD CONSTRAINT "job_work_orders_rateCardId_fkey" FOREIGN KEY ("rateCardId") REFERENCES "job_work_rates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_orders" ADD CONSTRAINT "job_work_orders_releasedById_fkey" FOREIGN KEY ("releasedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_orders" ADD CONSTRAINT "job_work_orders_closedById_fkey" FOREIGN KEY ("closedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_orders" ADD CONSTRAINT "job_work_orders_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_order_lines" ADD CONSTRAINT "job_work_order_lines_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "job_work_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_order_lines" ADD CONSTRAINT "job_work_order_lines_inputItemId_fkey" FOREIGN KEY ("inputItemId") REFERENCES "items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_order_lines" ADD CONSTRAINT "job_work_order_lines_inputSizeId_fkey" FOREIGN KEY ("inputSizeId") REFERENCES "sizes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_order_lines" ADD CONSTRAINT "job_work_order_lines_ownerCustomerId_fkey" FOREIGN KEY ("ownerCustomerId") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_order_lines" ADD CONSTRAINT "job_work_order_lines_outputItemId_fkey" FOREIGN KEY ("outputItemId") REFERENCES "items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_order_lines" ADD CONSTRAINT "job_work_order_lines_outputSizeId_fkey" FOREIGN KEY ("outputSizeId") REFERENCES "sizes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_rates" ADD CONSTRAINT "job_work_rates_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "operations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_rates" ADD CONSTRAINT "job_work_rates_jobWorkerId_fkey" FOREIGN KEY ("jobWorkerId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_rates" ADD CONSTRAINT "job_work_rates_styleId_fkey" FOREIGN KEY ("styleId") REFERENCES "styles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_rates" ADD CONSTRAINT "job_work_rates_itemCategoryId_fkey" FOREIGN KEY ("itemCategoryId") REFERENCES "item_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- The job work order's own series (JWO-2627-0001), for every company that has
-- none. Floor orders keep their MO-2627-0001-JW1 numbers.
INSERT INTO number_series (id, "companyId", "docType", prefix, separator, "financialYear", "lastNumber", padding, "isActive")
SELECT 'jwo-series-' || md5(c.id), c.id, 'JWO', 'JWO', '-', COALESCE(c."currentFY", ''), 0, 4, true
FROM company c
WHERE NOT EXISTS (SELECT 1 FROM number_series n WHERE n."companyId" = c.id AND n."docType" = 'JWO');
