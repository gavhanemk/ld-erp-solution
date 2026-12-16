-- A quotation can name a customer's brand (Masters → Outside Brands) it is
-- quoted for: a reference only, carried to the order made from it; the number
-- comes from its own brand. Optional; adds only.

-- AlterTable
ALTER TABLE "sales_quotations" ADD COLUMN     "outsideBrandId" TEXT;

-- AddForeignKey
ALTER TABLE "sales_quotations" ADD CONSTRAINT "sales_quotations_outsideBrandId_fkey" FOREIGN KEY ("outsideBrandId") REFERENCES "brands"("id") ON DELETE SET NULL ON UPDATE CASCADE;
