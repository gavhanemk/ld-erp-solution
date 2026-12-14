-- Sticker tracking, Phase 3 (12 Dec 2026, docs/16 R23): how a floor event's contractor
-- was set: their own login, picked by a supervisor, or the step's planned contractor
-- with nobody named ("planned, not confirmed" in reports). Additive: a new enum and
-- a nullable column; no existing row is changed.

-- CreateEnum
CREATE TYPE "ContractorSource" AS ENUM ('SIGNED_IN', 'PICKED', 'PLANNED');

-- AlterTable
ALTER TABLE "wip_events" ADD COLUMN     "contractorSource" "ContractorSource";
