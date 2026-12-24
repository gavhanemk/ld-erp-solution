-- Supplier advances and old-bill set-offs (Part A) — adds only.
--
-- One new table, supplier_advance_set_offs: which advance (a supplier payment
-- with no bill) cleared how much of which purchase bill, when, by whom, with
-- an optional note. Exactly one of invoiceId and openingBillNo is set — the
-- old-bill case is Part B, switched on later; the column exists now so Part B
-- needs no further migration on this table.
--
-- Two new optional columns on supplier_payments: the purchase order an
-- advance is for (reference only), and the TDS section an advance's own tax
-- was deducted under. Every new column is nullable, every existing row has
-- neither set, and nothing already in the database is renamed, dropped,
-- back-filled or rewritten.

-- AlterTable
ALTER TABLE "supplier_payments" ADD COLUMN "purchaseOrderId" TEXT,
ADD COLUMN "tdsSectionId" TEXT;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_tdsSectionId_fkey" FOREIGN KEY ("tdsSectionId") REFERENCES "tds_sections"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateTable
CREATE TABLE "supplier_advance_set_offs" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "invoiceId" TEXT,
    "openingBillNo" TEXT,
    "amount" DECIMAL(12,2) NOT NULL,
    "setOffDate" TIMESTAMP(3) NOT NULL,
    "note" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_advance_set_offs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "supplier_advance_set_offs_paymentId_invoiceId_key" ON "supplier_advance_set_offs"("paymentId", "invoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_advance_set_offs_paymentId_openingBillNo_key" ON "supplier_advance_set_offs"("paymentId", "openingBillNo");

-- CreateIndex
CREATE INDEX "supplier_advance_set_offs_invoiceId_idx" ON "supplier_advance_set_offs"("invoiceId");

-- AddForeignKey
ALTER TABLE "supplier_advance_set_offs" ADD CONSTRAINT "supplier_advance_set_offs_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "supplier_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_advance_set_offs" ADD CONSTRAINT "supplier_advance_set_offs_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "purchase_invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_advance_set_offs" ADD CONSTRAINT "supplier_advance_set_offs_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Exactly one of invoiceId (a purchase bill) and openingBillNo (an old bill
-- number, Part B) is set — never both, never neither.
ALTER TABLE "supplier_advance_set_offs" ADD CONSTRAINT "supplier_advance_set_off_target" CHECK ((("invoiceId" IS NOT NULL)::int + ("openingBillNo" IS NOT NULL)::int) = 1);

-- A set-off clears money, never zero or less of it.
ALTER TABLE "supplier_advance_set_offs" ADD CONSTRAINT "supplier_advance_set_off_amount" CHECK ("amount" > 0);
