-- Sticker tracking, Phase 4 (12 Dec 2026, docs/16 §2.7, R31): each process
-- keeps the fields recorded at it (a template), and a floor event keeps the
-- values it was saved with, each with the label and unit it had then, so a
-- later change to the template never changes how an old event reads.
-- Additive only: two nullable columns; no existing row is changed.

-- AlterTable
ALTER TABLE "operations" ADD COLUMN     "captureFields" JSONB;

-- AlterTable
ALTER TABLE "wip_events" ADD COLUMN     "data" JSONB;
