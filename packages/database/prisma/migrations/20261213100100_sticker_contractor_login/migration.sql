-- Sticker tracking, Phase 3 (12 Dec 2026, docs/16 §2.7, §5.2): contractors sign in
-- by phone and PIN, floor events say who did the work and whether the bundle was
-- scanned, and a bundle sticker counts its prints. Additive only: new columns are
-- nullable or have defaults, and no existing row is changed. The company's default
-- country code starts empty: a person sets it.

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "contractorId" TEXT,
ADD COLUMN     "pinFailedCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "pinHash" TEXT,
ADD COLUMN     "pinLockedUntil" TIMESTAMP(3),
ADD COLUMN     "pinPhone" TEXT;

-- AlterTable
ALTER TABLE "company" ADD COLUMN     "phoneCountryCode" TEXT;

-- AlterTable
ALTER TABLE "production_bundles" ADD COLUMN     "lastPrintedAt" TIMESTAMP(3),
ADD COLUMN     "printCount" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "wip_events" ADD COLUMN     "capturedAt" TIMESTAMP(3),
ADD COLUMN     "contractorId" TEXT,
ADD COLUMN     "scanned" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE UNIQUE INDEX "users_contractorId_key" ON "users"("contractorId");

-- CreateIndex
CREATE UNIQUE INDEX "users_pinPhone_key" ON "users"("pinPhone");

-- CreateIndex
CREATE INDEX "wip_events_contractorId_eventDate_idx" ON "wip_events"("contractorId", "eventDate");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_contractorId_fkey" FOREIGN KEY ("contractorId") REFERENCES "contractors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wip_events" ADD CONSTRAINT "wip_events_contractorId_fkey" FOREIGN KEY ("contractorId") REFERENCES "contractors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
