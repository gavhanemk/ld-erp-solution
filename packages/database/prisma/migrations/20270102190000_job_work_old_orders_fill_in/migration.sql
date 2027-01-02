-- Job work Part F (owner, 2 Jan 2027): orders from before Part A filled in from the Orders tab. Who filled each in and
-- when, who set its wastage % and when, a mark when something came back the old way after it was filled in, and on each
-- row of What must come back the pieces received before (they lower Still due only). Nullable columns and a column
-- with a default only: every saved record reads as before. Safe to apply before the code.

-- AlterTable
ALTER TABLE "job_work_orders" ADD COLUMN "filledInAt" TIMESTAMP(3),
ADD COLUMN "filledInById" TEXT,
ADD COLUMN "wastageSetAt" TIMESTAMP(3),
ADD COLUMN "wastageSetById" TEXT,
ADD COLUMN "piecesRecheckAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "job_work_order_outputs" ADD COLUMN "receivedBefore" DECIMAL(12,3) NOT NULL DEFAULT 0;

-- AddForeignKey
ALTER TABLE "job_work_orders" ADD CONSTRAINT "job_work_orders_filledInById_fkey" FOREIGN KEY ("filledInById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_orders" ADD CONSTRAINT "job_work_orders_wastageSetById_fkey" FOREIGN KEY ("wastageSetById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
