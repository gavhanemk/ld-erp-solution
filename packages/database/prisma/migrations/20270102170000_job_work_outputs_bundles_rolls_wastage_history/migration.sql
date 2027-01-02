-- Job work Part A (owner, 2 Jan 2027, second step): a fifth job work type, Cutting; what must come back linked to the
-- bundles it is and, for a fabric process, to the roll sent with its metres and rolls; and the history of every change
-- to a material's allowed wastage. A new enum value, nullable columns and new tables only: every saved record reads as
-- before. Safe to apply before the code.

-- AlterEnum
ALTER TYPE "JobWorkType" ADD VALUE 'CUTTING';

-- AlterTable
ALTER TABLE "job_work_order_outputs" ADD COLUMN "packageId" TEXT,
ADD COLUMN "rolls" INTEGER;

-- CreateTable
CREATE TABLE "job_work_output_bundles" (
    "id" TEXT NOT NULL,
    "outputId" TEXT NOT NULL,
    "bundleId" TEXT NOT NULL,
    "pieces" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "job_work_output_bundles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_work_wastage_changes" (
    "id" TEXT NOT NULL,
    "orderLineId" TEXT NOT NULL,
    "oldPct" DECIMAL(5,2) NOT NULL,
    "newPct" DECIMAL(5,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "changedById" TEXT NOT NULL,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "job_work_wastage_changes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "job_work_order_outputs_packageId_idx" ON "job_work_order_outputs"("packageId");

-- CreateIndex
CREATE UNIQUE INDEX "job_work_output_bundles_outputId_bundleId_key" ON "job_work_output_bundles"("outputId", "bundleId");

-- CreateIndex
CREATE INDEX "job_work_output_bundles_bundleId_idx" ON "job_work_output_bundles"("bundleId");

-- CreateIndex
CREATE INDEX "job_work_wastage_changes_orderLineId_idx" ON "job_work_wastage_changes"("orderLineId");

-- AddForeignKey
ALTER TABLE "job_work_order_outputs" ADD CONSTRAINT "job_work_order_outputs_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "stock_packages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_output_bundles" ADD CONSTRAINT "job_work_output_bundles_outputId_fkey" FOREIGN KEY ("outputId") REFERENCES "job_work_order_outputs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_output_bundles" ADD CONSTRAINT "job_work_output_bundles_bundleId_fkey" FOREIGN KEY ("bundleId") REFERENCES "production_bundles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_wastage_changes" ADD CONSTRAINT "job_work_wastage_changes_orderLineId_fkey" FOREIGN KEY ("orderLineId") REFERENCES "job_work_order_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_wastage_changes" ADD CONSTRAINT "job_work_wastage_changes_changedById_fkey" FOREIGN KEY ("changedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
