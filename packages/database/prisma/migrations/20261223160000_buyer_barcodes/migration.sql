-- Customers' own barcodes (23 Dec 2026; docs/superpowers/specs/2026-12-23-barcode-labelling-packing-design.md 7.5):
-- every buyer sticker we print, and every sticker a customer sends ready-printed, saved against our product (item and
-- size), so the scanner knows it. One barcode stands for one product per customer. A new table only: no existing
-- table or row changes.

-- CreateEnum
CREATE TYPE "BuyerBarcodeSource" AS ENUM ('PRINTED', 'SENT');

-- CreateTable
CREATE TABLE "buyer_barcodes" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "barcode" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "sizeId" TEXT,
    "source" "BuyerBarcodeSource" NOT NULL,
    "soLineId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "buyer_barcodes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "buyer_barcodes_barcode_idx" ON "buyer_barcodes"("barcode");

-- CreateIndex
CREATE INDEX "buyer_barcodes_itemId_sizeId_idx" ON "buyer_barcodes"("itemId", "sizeId");

-- CreateIndex
CREATE UNIQUE INDEX "buyer_barcodes_customerId_barcode_key" ON "buyer_barcodes"("customerId", "barcode");

-- AddForeignKey
ALTER TABLE "buyer_barcodes" ADD CONSTRAINT "buyer_barcodes_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "buyer_barcodes" ADD CONSTRAINT "buyer_barcodes_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "buyer_barcodes" ADD CONSTRAINT "buyer_barcodes_sizeId_fkey" FOREIGN KEY ("sizeId") REFERENCES "sizes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "buyer_barcodes" ADD CONSTRAINT "buyer_barcodes_soLineId_fkey" FOREIGN KEY ("soLineId") REFERENCES "sales_order_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "buyer_barcodes" ADD CONSTRAINT "buyer_barcodes_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

