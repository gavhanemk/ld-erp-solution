-- AlterTable
ALTER TABLE "opening_stock_lines" ADD COLUMN     "bundleId" TEXT,
ADD COLUMN     "moId" TEXT;

-- AlterTable
ALTER TABLE "manufacturing_orders" ADD COLUMN     "openingEntryId" TEXT,
ADD COLUMN     "openingRef" TEXT;

-- AlterTable
ALTER TABLE "cutting_orders" ADD COLUMN     "isOpening" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "production_bundles" ADD COLUMN     "oldRef" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "opening_stock_lines_bundleId_key" ON "opening_stock_lines"("bundleId");

-- CreateIndex
CREATE INDEX "opening_stock_lines_moId_idx" ON "opening_stock_lines"("moId");

-- CreateIndex
CREATE INDEX "manufacturing_orders_openingEntryId_idx" ON "manufacturing_orders"("openingEntryId");

-- AddForeignKey
ALTER TABLE "opening_stock_lines" ADD CONSTRAINT "opening_stock_lines_moId_fkey" FOREIGN KEY ("moId") REFERENCES "manufacturing_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "opening_stock_lines" ADD CONSTRAINT "opening_stock_lines_bundleId_fkey" FOREIGN KEY ("bundleId") REFERENCES "production_bundles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "manufacturing_orders" ADD CONSTRAINT "manufacturing_orders_openingEntryId_fkey" FOREIGN KEY ("openingEntryId") REFERENCES "opening_stocks"("id") ON DELETE SET NULL ON UPDATE CASCADE;
