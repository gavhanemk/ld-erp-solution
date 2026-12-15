-- A manufacturing order can name a customer's brand (Masters → Outside Brands)
-- the garments are made under. Optional; adds only.

-- AlterTable
ALTER TABLE "manufacturing_orders" ADD COLUMN     "outsideBrandId" TEXT;

-- AddForeignKey
ALTER TABLE "manufacturing_orders" ADD CONSTRAINT "manufacturing_orders_outsideBrandId_fkey" FOREIGN KEY ("outsideBrandId") REFERENCES "brands"("id") ON DELETE SET NULL ON UPDATE CASCADE;
