-- Sticker tracking, Phase 8 (12 Dec 2026, docs/16 §22): paper cards. Each
-- print of a work card is a version (only the newest is entered); each card
-- entered by the office is kept with its work date, who typed it and the
-- contractor's own figures; a floor event made from a card names its entry.
-- Additive only: two new tables and one nullable column; no existing row
-- changes.

-- AlterTable
ALTER TABLE "wip_events" ADD COLUMN     "cardEntryId" TEXT;

-- CreateTable
CREATE TABLE "floor_cards" (
    "id" TEXT NOT NULL,
    "transferId" TEXT NOT NULL,
    "kind" "FloorCardKind" NOT NULL DEFAULT 'WORK',
    "version" INTEGER NOT NULL,
    "rows" JSONB NOT NULL,
    "reason" TEXT,
    "printedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "floor_cards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "card_entries" (
    "id" TEXT NOT NULL,
    "cardId" TEXT NOT NULL,
    "moId" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "workDate" TIMESTAMP(3) NOT NULL,
    "contractorId" TEXT,
    "contractorChangeReason" TEXT,
    "signed" BOOLEAN NOT NULL DEFAULT false,
    "bySize" BOOLEAN NOT NULL DEFAULT false,
    "figures" JSONB NOT NULL,
    "notes" TEXT,
    "photoPath" TEXT,
    "status" "CardEntryStatus" NOT NULL DEFAULT 'POSTED',
    "enteredById" TEXT NOT NULL,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "undoneAt" TIMESTAMP(3),
    "undoneById" TEXT,
    "undoReason" TEXT,
    "clientKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "card_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "floor_cards_transferId_kind_version_key" ON "floor_cards"("transferId", "kind", "version");

-- CreateIndex
CREATE UNIQUE INDEX "card_entries_clientKey_key" ON "card_entries"("clientKey");

-- CreateIndex
CREATE INDEX "card_entries_cardId_idx" ON "card_entries"("cardId");

-- CreateIndex
CREATE INDEX "card_entries_stepId_status_idx" ON "card_entries"("stepId", "status");

-- CreateIndex
CREATE INDEX "card_entries_contractorId_workDate_idx" ON "card_entries"("contractorId", "workDate");

-- CreateIndex
CREATE INDEX "wip_events_cardEntryId_idx" ON "wip_events"("cardEntryId");

-- AddForeignKey
ALTER TABLE "wip_events" ADD CONSTRAINT "wip_events_cardEntryId_fkey" FOREIGN KEY ("cardEntryId") REFERENCES "card_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "floor_cards" ADD CONSTRAINT "floor_cards_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "process_transfers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "card_entries" ADD CONSTRAINT "card_entries_cardId_fkey" FOREIGN KEY ("cardId") REFERENCES "floor_cards"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "card_entries" ADD CONSTRAINT "card_entries_contractorId_fkey" FOREIGN KEY ("contractorId") REFERENCES "contractors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
