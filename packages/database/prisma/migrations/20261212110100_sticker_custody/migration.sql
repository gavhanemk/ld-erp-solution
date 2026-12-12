-- Sticker tracking, Phase 2 (11 Dec 2026, docs/16 §2): roll custody and
-- rolls-recorded lays. Additive only: new columns are nullable or have defaults,
-- new tables are empty, and no existing row is changed. "Keep tracking after
-- issue" (item_categories.trackOnFloor) starts off everywhere: a person switches
-- it on. A sticker in a store keeps its store in warehouseId, as before; the
-- holder columns are filled only when it is on the floor.

-- AlterTable
ALTER TABLE "cutting_orders" ADD COLUMN     "markerLength" DECIMAL(8,3),
ADD COLUMN     "rollsRecorded" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "item_categories" ADD COLUMN     "trackOnFloor" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "production_bundles" ADD COLUMN     "plyFrom" INTEGER,
ADD COLUMN     "plyTo" INTEGER;

-- AlterTable
ALTER TABLE "stock_package_moves" ADD COLUMN     "holderId" TEXT,
ADD COLUMN     "holderKind" "HolderKind",
ADD COLUMN     "lossReasonId" TEXT;

-- AlterTable
ALTER TABLE "stock_packages" ADD COLUMN     "heldForMoId" TEXT,
ADD COLUMN     "heldSince" TIMESTAMP(3),
ADD COLUMN     "holderId" TEXT,
ADD COLUMN     "holderKind" "HolderKind",
ADD COLUMN     "openHandoverId" TEXT;

-- CreateTable
CREATE TABLE "package_handovers" (
    "id" TEXT NOT NULL,
    "packageId" TEXT NOT NULL,
    "fromKind" "HolderKind" NOT NULL,
    "fromId" TEXT NOT NULL,
    "toKind" "HolderKind" NOT NULL,
    "toId" TEXT NOT NULL,
    "moId" TEXT,
    "sentQty" DECIMAL(10,3) NOT NULL,
    "receivedQty" DECIMAL(10,3),
    "shortQty" DECIMAL(10,3) NOT NULL DEFAULT 0,
    "excessQty" DECIMAL(10,3) NOT NULL DEFAULT 0,
    "settledQty" DECIMAL(10,3) NOT NULL DEFAULT 0,
    "lossReasonId" TEXT,
    "status" "HandoverStatus" NOT NULL DEFAULT 'IN_TRANSIT',
    "referenceType" TEXT,
    "referenceId" TEXT,
    "referenceNumber" TEXT,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentById" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3),
    "receivedById" TEXT,
    "receivedForContractorId" TEXT,
    "scanned" BOOLEAN NOT NULL DEFAULT false,
    "clientKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "package_handovers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loss_reasons" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "paidBy" "LossPaidBy" NOT NULL,
    "appliesTo" "LossAppliesTo" NOT NULL DEFAULT 'BOTH',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "loss_reasons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cutting_lay_rolls" (
    "id" TEXT NOT NULL,
    "cuttingOrderId" TEXT NOT NULL,
    "packageId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "plyFrom" INTEGER NOT NULL,
    "plyTo" INTEGER NOT NULL,
    "plies" INTEGER NOT NULL,
    "receivedQty" DECIMAL(10,3) NOT NULL,
    "usedQty" DECIMAL(10,3) NOT NULL,
    "endBitQty" DECIMAL(10,3) NOT NULL DEFAULT 0,
    "damageQty" DECIMAL(10,3) NOT NULL DEFAULT 0,
    "damageReasonId" TEXT,
    "shortQty" DECIMAL(10,3) NOT NULL DEFAULT 0,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "cutting_lay_rolls_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "package_handovers_clientKey_key" ON "package_handovers"("clientKey");

-- CreateIndex
CREATE INDEX "package_handovers_packageId_sentAt_idx" ON "package_handovers"("packageId", "sentAt");

-- CreateIndex
CREATE INDEX "package_handovers_toKind_toId_status_idx" ON "package_handovers"("toKind", "toId", "status");

-- CreateIndex
CREATE INDEX "package_handovers_referenceType_referenceId_idx" ON "package_handovers"("referenceType", "referenceId");

-- CreateIndex
CREATE UNIQUE INDEX "loss_reasons_name_key" ON "loss_reasons"("name");

-- CreateIndex
CREATE INDEX "cutting_lay_rolls_packageId_idx" ON "cutting_lay_rolls"("packageId");

-- CreateIndex
CREATE UNIQUE INDEX "cutting_lay_rolls_cuttingOrderId_packageId_key" ON "cutting_lay_rolls"("cuttingOrderId", "packageId");

-- CreateIndex
CREATE UNIQUE INDEX "cutting_lay_rolls_cuttingOrderId_seq_key" ON "cutting_lay_rolls"("cuttingOrderId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "stock_packages_openHandoverId_key" ON "stock_packages"("openHandoverId");

-- CreateIndex
CREATE INDEX "stock_packages_holderKind_holderId_status_idx" ON "stock_packages"("holderKind", "holderId", "status");

-- CreateIndex
CREATE INDEX "stock_packages_heldForMoId_idx" ON "stock_packages"("heldForMoId");

-- AddForeignKey
ALTER TABLE "stock_packages" ADD CONSTRAINT "stock_packages_heldForMoId_fkey" FOREIGN KEY ("heldForMoId") REFERENCES "manufacturing_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_packages" ADD CONSTRAINT "stock_packages_openHandoverId_fkey" FOREIGN KEY ("openHandoverId") REFERENCES "package_handovers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_package_moves" ADD CONSTRAINT "stock_package_moves_lossReasonId_fkey" FOREIGN KEY ("lossReasonId") REFERENCES "loss_reasons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_handovers" ADD CONSTRAINT "package_handovers_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "stock_packages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_handovers" ADD CONSTRAINT "package_handovers_moId_fkey" FOREIGN KEY ("moId") REFERENCES "manufacturing_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_handovers" ADD CONSTRAINT "package_handovers_lossReasonId_fkey" FOREIGN KEY ("lossReasonId") REFERENCES "loss_reasons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_handovers" ADD CONSTRAINT "package_handovers_sentById_fkey" FOREIGN KEY ("sentById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_handovers" ADD CONSTRAINT "package_handovers_receivedById_fkey" FOREIGN KEY ("receivedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_handovers" ADD CONSTRAINT "package_handovers_receivedForContractorId_fkey" FOREIGN KEY ("receivedForContractorId") REFERENCES "contractors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cutting_lay_rolls" ADD CONSTRAINT "cutting_lay_rolls_cuttingOrderId_fkey" FOREIGN KEY ("cuttingOrderId") REFERENCES "cutting_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cutting_lay_rolls" ADD CONSTRAINT "cutting_lay_rolls_packageId_fkey" FOREIGN KEY ("packageId") REFERENCES "stock_packages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cutting_lay_rolls" ADD CONSTRAINT "cutting_lay_rolls_damageReasonId_fkey" FOREIGN KEY ("damageReasonId") REFERENCES "loss_reasons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
