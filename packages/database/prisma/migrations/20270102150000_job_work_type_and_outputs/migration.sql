-- Job work Part A (owner, 2 Jan 2027): what kind of job work an order is, what must come back on it, and the wastage
-- allowed on each material sent. A new enum, a nullable column, a column with a default and a new table only: every
-- saved record reads as before (an order from before has no type and nothing listed to come back until someone fills
-- it in). Safe to apply before the code.

-- CreateEnum
CREATE TYPE "JobWorkType" AS ENUM ('COMPLETE_GARMENT', 'STITCHING', 'PIECE_PROCESS', 'FABRIC_PROCESS');

-- AlterTable
ALTER TABLE "job_work_orders" ADD COLUMN "workType" "JobWorkType";

-- AlterTable
ALTER TABLE "job_work_order_lines" ADD COLUMN "allowedWastagePct" DECIMAL(5,2) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "job_work_order_outputs" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "itemId" TEXT,
    "moLineId" TEXT,
    "color" TEXT,
    "sizeId" TEXT,
    "qty" DECIMAL(12,3) NOT NULL,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "job_work_order_outputs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "job_work_order_outputs_orderId_lineNo_key" ON "job_work_order_outputs"("orderId", "lineNo");

-- CreateIndex
CREATE INDEX "job_work_order_outputs_moLineId_idx" ON "job_work_order_outputs"("moLineId");

-- AddForeignKey
ALTER TABLE "job_work_order_outputs" ADD CONSTRAINT "job_work_order_outputs_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "job_work_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_order_outputs" ADD CONSTRAINT "job_work_order_outputs_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_order_outputs" ADD CONSTRAINT "job_work_order_outputs_moLineId_fkey" FOREIGN KEY ("moLineId") REFERENCES "mo_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_order_outputs" ADD CONSTRAINT "job_work_order_outputs_sizeId_fkey" FOREIGN KEY ("sizeId") REFERENCES "sizes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
