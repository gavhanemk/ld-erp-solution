-- Sticker tracking, Phase 6 (12 Dec 2026, owner): a process's normal
-- turnaround in days. The Turnaround report calls in-house work at a stage
-- late after it; blank keeps the days-held setting. Work at an outside unit
-- stays late against its job work order's due date. Additive: one nullable
-- column; no existing row changes.

-- AlterTable
ALTER TABLE "operations" ADD COLUMN     "normalTurnaroundDays" INTEGER;
