-- Sticker tracking Phase 8, the owner's answers of 14 Dec 2026 (docs/16 §22.3).
-- The company's time zone, for the floor's days (a paper card's work date, late
-- entries, the day list): no default, set in Settings → Company.
ALTER TABLE "company" ADD COLUMN     "timeZone" TEXT;

-- The contractor bundles sent on our floor were given to, picked when they were
-- sent; printed on the work card. Empty on every transfer made before.
ALTER TABLE "process_transfers" ADD COLUMN     "contractorId" TEXT;

-- CreateIndex
CREATE INDEX "process_transfers_contractorId_idx" ON "process_transfers"("contractorId");

-- AddForeignKey
ALTER TABLE "process_transfers" ADD CONSTRAINT "process_transfers_contractorId_fkey" FOREIGN KEY ("contractorId") REFERENCES "contractors"("id") ON DELETE SET NULL ON UPDATE CASCADE;
