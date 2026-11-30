-- Brand-wise numbering (30 Nov 2026): sales orders, quotations and MOs carry
-- the brand's document prefix (LDC-2627-0001, VHA-2627-0002, STI-2627-0003)
-- on the one running count per document type and year. One new column.

-- AlterTable
ALTER TABLE "brands" ADD COLUMN "docPrefix" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "brands_docPrefix_key" ON "brands"("docPrefix");

-- Our own brands start from their brand code; LD Cotton Mills (the default
-- brand, code LD) prints LDC. Customers' brands number nothing.
UPDATE "brands"
SET "docPrefix" = CASE
  WHEN "isDefault" AND "code" = 'LD' AND NOT EXISTS (SELECT 1 FROM "brands" b WHERE b."code" = 'LDC') THEN 'LDC'
  ELSE "code"
END
WHERE "type" <> 'CUSTOM' AND "code" ~ '^[A-Z0-9]{1,6}$';

-- Where no sales order, quotation or MO exists yet, its count starts again
-- from 0001 (the owner, 30 Nov 2026: live has none). Where any exists, the
-- count runs on, so no number is ever issued twice.
UPDATE "number_series" SET "lastNumber" = 0, "reuseFloor" = 0
WHERE "docType" = 'SO' AND NOT EXISTS (SELECT 1 FROM "sales_orders");
UPDATE "number_series" SET "lastNumber" = 0, "reuseFloor" = 0
WHERE "docType" = 'QT' AND NOT EXISTS (SELECT 1 FROM "sales_quotations");
UPDATE "number_series" SET "lastNumber" = 0, "reuseFloor" = 0
WHERE "docType" = 'MO' AND NOT EXISTS (SELECT 1 FROM "manufacturing_orders");
