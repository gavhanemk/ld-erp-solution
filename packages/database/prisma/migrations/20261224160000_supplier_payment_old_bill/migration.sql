-- Supplier payments against old bills (Part B) — adds only.
--
-- One new optional column on supplier_payments, openingBillNo: the number of
-- a supplier's bill still unpaid from the old books (an opening bill reference
-- brought in through Accounts → Opening) that a payment settles. It is set
-- only on a payment with no purchase bill. A payment with neither a purchase
-- bill nor an old bill number stays an advance, exactly as today.
--
-- One new index, on (supplierId, openingBillNo), for reading a supplier's
-- old-bill payments.
--
-- The column is nullable and every existing row has it empty, so every
-- existing payment — every advance and every bill payment — reads and posts
-- exactly as before. Nothing already in the database is renamed, dropped,
-- back-filled or rewritten.

-- AlterTable
ALTER TABLE "supplier_payments" ADD COLUMN "openingBillNo" TEXT;

-- CreateIndex
CREATE INDEX "supplier_payments_supplierId_openingBillNo_idx" ON "supplier_payments"("supplierId", "openingBillNo");
