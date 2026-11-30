-- Job work to GST and SAP-subcontracting standard (29 Nov 2026): a declared
-- material value (on the customer's receipt and each challan line), the
-- section 143 deadline from the principal's own challan, the rolls that went
-- out, e-way bill and LR date, value approval, closing by hand, and goods
-- that came back rejected. New columns, one new table and one new status
-- only; nothing existing changes.

-- AlterEnum
ALTER TYPE "JobWorkStatus" ADD VALUE IF NOT EXISTS 'PENDING_APPROVAL';

-- AlterTable
ALTER TABLE "customer_grn_lines" ADD COLUMN "declaredUnitValue" DECIMAL(14,4);

-- AlterTable
ALTER TABLE "job_work_challans"
    ADD COLUMN "eWayBillNo" TEXT,
    ADD COLUMN "eWayBillDate" TIMESTAMP(3),
    ADD COLUMN "lrDate" TIMESTAMP(3),
    ADD COLUMN "valueApprovedById" TEXT,
    ADD COLUMN "valueApprovedAt" TIMESTAMP(3),
    ADD COLUMN "closedById" TEXT,
    ADD COLUMN "closedAt" TIMESTAMP(3),
    ADD COLUMN "closeReason" TEXT;

-- AlterTable
ALTER TABLE "job_work_challan_lines"
    ADD COLUMN "declaredUnitValue" DECIMAL(14,4),
    ADD COLUMN "valueSource" TEXT,
    ADD COLUMN "gstBaseDate" TIMESTAMP(3),
    ADD COLUMN "gstReturnBy" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "job_work_returns"
    ADD COLUMN "theirChallanDate" TIMESTAMP(3),
    ADD COLUMN "eWayBillNo" TEXT;

-- AlterTable
ALTER TABLE "job_work_return_lines" ADD COLUMN "rejectedQty" DECIMAL(10,3) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "job_work_challan_rolls" (
    "id" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "packageId" TEXT,
    "rollId" TEXT,
    "customerGrnId" TEXT,
    "barcode" TEXT NOT NULL,
    "qty" DECIMAL(10,3) NOT NULL,
    "lotNo" TEXT,
    "designNo" TEXT,
    "grade" TEXT NOT NULL DEFAULT 'A',
    "baleNo" TEXT,
    "partyChallanNo" TEXT,
    "partyChallanDate" TIMESTAMP(3),
    "receiptNumber" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "job_work_challan_rolls_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "job_work_challan_rolls_lineId_idx" ON "job_work_challan_rolls"("lineId");

-- CreateIndex
CREATE INDEX "job_work_challan_rolls_rollId_idx" ON "job_work_challan_rolls"("rollId");

-- CreateIndex
CREATE INDEX "job_work_challan_rolls_packageId_idx" ON "job_work_challan_rolls"("packageId");

-- AddForeignKey
ALTER TABLE "job_work_challans" ADD CONSTRAINT "job_work_challans_valueApprovedById_fkey" FOREIGN KEY ("valueApprovedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_challans" ADD CONSTRAINT "job_work_challans_closedById_fkey" FOREIGN KEY ("closedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_challan_rolls" ADD CONSTRAINT "job_work_challan_rolls_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "job_work_challan_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_challan_rolls" ADD CONSTRAINT "job_work_challan_rolls_rollId_fkey" FOREIGN KEY ("rollId") REFERENCES "customer_grn_rolls"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_challan_rolls" ADD CONSTRAINT "job_work_challan_rolls_customerGrnId_fkey" FOREIGN KEY ("customerGrnId") REFERENCES "customer_grn"("id") ON DELETE SET NULL ON UPDATE CASCADE;
