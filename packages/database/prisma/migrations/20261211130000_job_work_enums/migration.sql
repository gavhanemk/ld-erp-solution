-- Job Work Out, Phase 1 (docs/15-job-work-out.md §5.2): the enums Phase 1 uses,
-- and the job work order's new statuses. On their own, so no later statement in
-- the same transaction uses a value added here. Nothing uses them yet.

-- CreateEnum
CREATE TYPE "JobWorkMode" AS ENUM ('SAME_ITEM', 'CONVERTS');

-- CreateEnum
CREATE TYPE "RateBasis" AS ENUM ('PER_PIECE', 'PER_DOZEN', 'PER_METRE', 'PER_KG', 'LUMP_SUM');

-- CreateEnum
CREATE TYPE "JobWorkSource" AS ENUM ('STORE', 'FLOOR');

-- CreateEnum
CREATE TYPE "MsmeCategory" AS ENUM ('MICRO', 'SMALL', 'MEDIUM');

-- AlterEnum
ALTER TYPE "JobWorkOrderStatus" ADD VALUE 'DRAFT';
ALTER TYPE "JobWorkOrderStatus" ADD VALUE 'RELEASED';
ALTER TYPE "JobWorkOrderStatus" ADD VALUE 'IN_PROGRESS';
ALTER TYPE "JobWorkOrderStatus" ADD VALUE 'COMPLETED';
ALTER TYPE "JobWorkOrderStatus" ADD VALUE 'SHORT_CLOSED';
