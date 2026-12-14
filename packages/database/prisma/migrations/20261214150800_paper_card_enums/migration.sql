-- Sticker tracking, Phase 8 (12 Dec 2026, docs/16 §22): the paper path. A floor
-- entry made from a paper card the contractor signed (PAPER), a damaged panel
-- recut from an end-bit (RECUT), what a printed card is for, and where a card's
-- entry stands. In a migration of their own: Postgres refuses a new enum value
-- used in the transaction that adds it.

-- CreateEnum
CREATE TYPE "FloorCardKind" AS ENUM ('WORK', 'ALTERATION');

-- CreateEnum
CREATE TYPE "CardEntryStatus" AS ENUM ('POSTED', 'PENDING', 'UNDONE');

-- AlterEnum
ALTER TYPE "ContractorSource" ADD VALUE 'PAPER';

-- AlterEnum
ALTER TYPE "WipEventType" ADD VALUE 'RECUT';
