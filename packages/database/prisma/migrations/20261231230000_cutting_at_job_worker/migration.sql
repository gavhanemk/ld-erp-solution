-- Job work Part 6 (31 Dec 2026): cutting done by a job worker. A cutting issue (and each batch received against it)
-- names the MO's Job Work Out order whose challan took the fabric to them. A new nullable column only: every saved
-- cutting reads as before, as one of ours. Safe to apply before the code.

-- AlterTable
ALTER TABLE "cutting_orders" ADD COLUMN "jobWorkOrderId" TEXT;

-- CreateIndex
CREATE INDEX "cutting_orders_jobWorkOrderId_idx" ON "cutting_orders"("jobWorkOrderId");

-- AddForeignKey
ALTER TABLE "cutting_orders" ADD CONSTRAINT "cutting_orders_jobWorkOrderId_fkey" FOREIGN KEY ("jobWorkOrderId") REFERENCES "job_work_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
