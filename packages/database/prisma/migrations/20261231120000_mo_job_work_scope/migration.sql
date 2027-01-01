-- The MO's Job Work Out (31 Dec 2026; job work design Part 3): a job work order made from the order says what it
-- covers, one outside process or the complete outsource. A new nullable column: every saved order reads as before.
-- Safe to apply before the code.

-- CreateEnum
CREATE TYPE "MoJobWorkScope" AS ENUM ('PROCESS', 'COMPLETE');

-- AlterTable
ALTER TABLE "job_work_orders" ADD COLUMN "moScope" "MoJobWorkScope";
