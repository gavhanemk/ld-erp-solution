-- Sticker tracking, Phase 3 (12 Dec 2026, docs/16 §4.4): why pieces were damaged,
-- rejected or short, on each floor ledger row, from Masters → Loss Reasons. One
-- save can carry pieces with different reasons, so the reason lives on the row,
-- not the event. Additive only: a new nullable column, and no existing row is
-- changed. Rows saved before it keep their event's free-text reason.

-- AlterTable
ALTER TABLE "wip_entries" ADD COLUMN     "lossReasonId" TEXT;

-- CreateIndex
CREATE INDEX "wip_entries_lossReasonId_idx" ON "wip_entries"("lossReasonId");

-- AddForeignKey
ALTER TABLE "wip_entries" ADD CONSTRAINT "wip_entries_lossReasonId_fkey" FOREIGN KEY ("lossReasonId") REFERENCES "loss_reasons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
