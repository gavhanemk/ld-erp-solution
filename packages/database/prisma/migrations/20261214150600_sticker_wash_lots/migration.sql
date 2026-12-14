-- Sticker tracking, Phase 5 (12 Dec 2026, docs/16 §2.8, §4.0, R25, R26): wash
-- lots. A lot groups one order's bundles washed together; each bundle keeps
-- its sticker and is counted out under its own code. Bundles made out of a lot
-- (when the washer mixed them) and the floor events of a lot name it. A
-- process says whether bundles go through it in lots. Additive only: new
-- nullable columns, a flag that defaults to off, a new table; no existing row
-- changes.

-- AlterTable
ALTER TABLE "operations" ADD COLUMN     "worksInLots" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "production_bundles" ADD COLUMN     "washLotId" TEXT;

-- AlterTable
ALTER TABLE "wip_events" ADD COLUMN     "washLotId" TEXT;

-- CreateTable
CREATE TABLE "wash_lots" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "moId" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "vendorId" TEXT,
    "contractorId" TEXT,
    "recipe" TEXT,
    "status" "WashLotStatus" NOT NULL DEFAULT 'OPEN',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "washedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "regroupReason" TEXT,
    "notes" TEXT,
    "printCount" INTEGER NOT NULL DEFAULT 0,
    "lastPrintedAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "clientKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "wash_lots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "wash_lots_code_key" ON "wash_lots"("code");

-- CreateIndex
CREATE UNIQUE INDEX "wash_lots_clientKey_key" ON "wash_lots"("clientKey");

-- CreateIndex
CREATE INDEX "wash_lots_moId_status_idx" ON "wash_lots"("moId", "status");

-- CreateIndex
CREATE INDEX "wash_lots_stepId_status_idx" ON "wash_lots"("stepId", "status");

-- CreateIndex
CREATE INDEX "production_bundles_washLotId_idx" ON "production_bundles"("washLotId");

-- CreateIndex
CREATE INDEX "wip_events_washLotId_idx" ON "wip_events"("washLotId");

-- AddForeignKey
ALTER TABLE "production_bundles" ADD CONSTRAINT "production_bundles_washLotId_fkey" FOREIGN KEY ("washLotId") REFERENCES "wash_lots"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wip_events" ADD CONSTRAINT "wip_events_washLotId_fkey" FOREIGN KEY ("washLotId") REFERENCES "wash_lots"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wash_lots" ADD CONSTRAINT "wash_lots_moId_fkey" FOREIGN KEY ("moId") REFERENCES "manufacturing_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wash_lots" ADD CONSTRAINT "wash_lots_stepId_fkey" FOREIGN KEY ("stepId") REFERENCES "mo_steps"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wash_lots" ADD CONSTRAINT "wash_lots_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wash_lots" ADD CONSTRAINT "wash_lots_contractorId_fkey" FOREIGN KEY ("contractorId") REFERENCES "contractors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wash_lots" ADD CONSTRAINT "wash_lots_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The WL series for every company (WL-2627-0001), restarting each financial
-- year, as JWLOT's; any already set up is kept.
INSERT INTO number_series (id, "companyId", "docType", prefix, separator, "financialYear", "lastNumber", padding, "isActive")
SELECT 'wash-lot-series-' || md5(c.id), c.id, 'WL', 'WL', '-', COALESCE(c."currentFY", ''), 0, 4, true
FROM company c
WHERE NOT EXISTS (SELECT 1 FROM number_series n WHERE n."companyId"=c.id AND n."docType"='WL');
