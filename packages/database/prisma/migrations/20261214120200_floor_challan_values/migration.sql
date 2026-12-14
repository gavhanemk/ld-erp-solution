-- Job Work Out Phase 5 (docs/15 §16.3): a floor challan's value per piece when
-- the style has no approved BOM — typed by the sender and approved by someone
-- else BEFORE the challan goes (owner, 12 Dec 2026): it decides the e-way bill
-- and the challan's GST value. A new table; nothing existing is changed.

-- CreateTable
CREATE TABLE "floor_challan_values" (
    "id" TEXT NOT NULL,
    "moLineId" TEXT NOT NULL,
    "fromStepId" TEXT NOT NULL,
    "valuePerPiece" DECIMAL(14,4) NOT NULL,
    "note" TEXT,
    "askedById" TEXT NOT NULL,
    "askedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "rejectedById" TEXT,
    "rejectedAt" TIMESTAMP(3),
    "rejectReason" TEXT,

    CONSTRAINT "floor_challan_values_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "floor_challan_values_moLineId_fromStepId_idx" ON "floor_challan_values"("moLineId", "fromStepId");

-- AddForeignKey
ALTER TABLE "floor_challan_values" ADD CONSTRAINT "floor_challan_values_moLineId_fkey" FOREIGN KEY ("moLineId") REFERENCES "mo_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "floor_challan_values" ADD CONSTRAINT "floor_challan_values_fromStepId_fkey" FOREIGN KEY ("fromStepId") REFERENCES "mo_steps"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "floor_challan_values" ADD CONSTRAINT "floor_challan_values_askedById_fkey" FOREIGN KEY ("askedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "floor_challan_values" ADD CONSTRAINT "floor_challan_values_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "floor_challan_values" ADD CONSTRAINT "floor_challan_values_rejectedById_fkey" FOREIGN KEY ("rejectedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
