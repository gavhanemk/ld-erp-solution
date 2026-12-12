-- Job Work Out Phase 4 review (owner, 12 Dec 2026): TDS still to deduct from a supplier.
-- A catch-up a bill could not carry is pending on the supplier until their next bill or
-- payment takes it; the TDS register lists it. One new table; nothing else changes.

-- CreateTable
CREATE TABLE "pending_tds" (
    "id" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "tdsSectionId" TEXT,
    "amount" DECIMAL(12,2) NOT NULL,
    "billId" TEXT,
    "paymentId" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pending_tds_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "pending_tds_supplierId_idx" ON "pending_tds"("supplierId");

-- CreateIndex
CREATE INDEX "pending_tds_billId_idx" ON "pending_tds"("billId");

-- CreateIndex
CREATE INDEX "pending_tds_paymentId_idx" ON "pending_tds"("paymentId");

-- AddForeignKey
ALTER TABLE "pending_tds" ADD CONSTRAINT "pending_tds_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pending_tds" ADD CONSTRAINT "pending_tds_tdsSectionId_fkey" FOREIGN KEY ("tdsSectionId") REFERENCES "tds_sections"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pending_tds" ADD CONSTRAINT "pending_tds_billId_fkey" FOREIGN KEY ("billId") REFERENCES "purchase_invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pending_tds" ADD CONSTRAINT "pending_tds_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "supplier_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

