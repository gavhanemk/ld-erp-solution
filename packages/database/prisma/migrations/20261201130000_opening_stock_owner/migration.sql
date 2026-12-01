-- Opening stock lines say whose stock they are (1 Dec 2026), as transfer, adjustment
-- and job-work lines already do: ours (the default, which every existing line takes)
-- or a customer's material kept in our store. Additive only.

-- AlterTable
ALTER TABLE "opening_stock_lines" ADD COLUMN     "ownerCustomerId" TEXT,
ADD COLUMN     "ownership" "StockOwnership" NOT NULL DEFAULT 'OWNED';

-- CreateIndex
CREATE INDEX "opening_stock_lines_ownerCustomerId_idx" ON "opening_stock_lines"("ownerCustomerId");

-- AddForeignKey
ALTER TABLE "opening_stock_lines" ADD CONSTRAINT "opening_stock_lines_ownerCustomerId_fkey" FOREIGN KEY ("ownerCustomerId") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

