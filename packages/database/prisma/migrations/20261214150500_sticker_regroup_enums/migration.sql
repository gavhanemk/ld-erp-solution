-- Sticker tracking, Phase 5 (12 Dec 2026, docs/16 §2, §4): the floor's REGROUP
-- event (a wash lot's pieces re-bundled, only when the washer mixed the
-- bundles) and where a wash lot stands. In a migration of their own: Postgres
-- refuses a new enum value used in the transaction that adds it.

-- CreateEnum
CREATE TYPE "WashLotStatus" AS ENUM ('OPEN', 'WASHED', 'CLOSED', 'CANCELLED');

-- AlterEnum
ALTER TYPE "WipEventType" ADD VALUE 'REGROUP';
