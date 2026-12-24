-- A purchase order can name a customer's brand (Masters → Outside Brands) it is
-- bought for, beside its in-house brand: a reference only; the order's number
-- never comes from it. Optional; adds only.

-- AlterTable
ALTER TABLE "purchase_orders" ADD COLUMN     "outsideBrandId" TEXT;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_outsideBrandId_fkey" FOREIGN KEY ("outsideBrandId") REFERENCES "brands"("id") ON DELETE SET NULL ON UPDATE CASCADE;
