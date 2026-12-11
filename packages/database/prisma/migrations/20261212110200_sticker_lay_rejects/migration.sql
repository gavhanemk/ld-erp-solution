-- Sticker tracking, Phase 2 (11 Dec 2026, docs/16 R12): pieces cut but rejected
-- at a lay, by size. Additive only: a new nullable column, no row changed.

-- AlterTable
ALTER TABLE "cutting_orders" ADD COLUMN     "rejectedBreakup" JSONB;
