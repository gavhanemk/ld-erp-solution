-- A sales order can name a customer's brand (Masters → Outside Brands) it is
-- made for: a reference only; the order's number comes from its own brand.
-- Optional; adds only.

-- AlterTable
ALTER TABLE "sales_orders" ADD COLUMN     "outsideBrandId" TEXT;

-- AddForeignKey
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_outsideBrandId_fkey" FOREIGN KEY ("outsideBrandId") REFERENCES "brands"("id") ON DELETE SET NULL ON UPDATE CASCADE;
