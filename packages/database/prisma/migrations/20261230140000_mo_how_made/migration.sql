-- How an order is made (30 Dec 2026, the owner; job work design Part 2): our factory, some processes outside, or a
-- complete outsource, and the job worker each outside stage goes to. Adds only empty columns: every saved order reads
-- as before (no choice stored: read from its stages). Safe to apply before the code.

-- CreateEnum
CREATE TYPE "MOMakeMode" AS ENUM ('IN_HOUSE', 'SOME_OUTSIDE', 'COMPLETE_OUTSOURCE');

-- AlterTable
ALTER TABLE "manufacturing_orders" ADD COLUMN     "makeMode" "MOMakeMode",
ADD COLUMN     "outsourceJobWorkerId" TEXT,
ADD COLUMN     "outsourceRate" DECIMAL(10,2);

-- AlterTable
ALTER TABLE "mo_steps" ADD COLUMN     "jobWorkerId" TEXT;

-- AddForeignKey
ALTER TABLE "manufacturing_orders" ADD CONSTRAINT "manufacturing_orders_outsourceJobWorkerId_fkey" FOREIGN KEY ("outsourceJobWorkerId") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mo_steps" ADD CONSTRAINT "mo_steps_jobWorkerId_fkey" FOREIGN KEY ("jobWorkerId") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
