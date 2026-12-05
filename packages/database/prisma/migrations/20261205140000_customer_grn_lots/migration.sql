-- Lots and roll keys on Job Work In (5 Dec 2026). A receipt gets its own lot
-- from the JWLOT series (JWLOT-2627-00001) on its first save; each material on
-- it is an inventory lot under that (JWLOT-2627-00001-01, -02), and each roll
-- of a material a key under its lot (JWLOT-2627-00001-01-03). None is ever
-- reused. Old receipts keep their rolls as they are, with no lot.

-- CreateTable
CREATE TABLE IF NOT EXISTS "lots" (
    "id" TEXT NOT NULL,
    "lotNumber" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "qty" DECIMAL(10,3) NOT NULL,
    "rollCount" INTEGER NOT NULL DEFAULT 0,
    "nextRollNo" INTEGER NOT NULL DEFAULT 1,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "customerId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT,

    CONSTRAINT "lots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "lots_lotNumber_key" ON "lots"("lotNumber");
CREATE INDEX IF NOT EXISTS "lots_sourceType_sourceId_idx" ON "lots"("sourceType", "sourceId");
CREATE INDEX IF NOT EXISTS "lots_itemId_idx" ON "lots"("itemId");

-- AlterTable
ALTER TABLE "customer_grn" ADD COLUMN IF NOT EXISTS "lotNo" TEXT;
ALTER TABLE "customer_grn" ADD COLUMN IF NOT EXISTS "lotSeq" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS "customer_grn_lotNo_idx" ON "customer_grn"("lotNo");

ALTER TABLE "customer_grn_lines" ADD COLUMN IF NOT EXISTS "lotId" TEXT;
CREATE INDEX IF NOT EXISTS "customer_grn_lines_lotId_idx" ON "customer_grn_lines"("lotId");

ALTER TABLE "customer_grn_rolls" ADD COLUMN IF NOT EXISTS "rollNo" INTEGER;
ALTER TABLE "customer_grn_rolls" ADD COLUMN IF NOT EXISTS "rollKey" TEXT;
CREATE INDEX IF NOT EXISTS "customer_grn_rolls_rollKey_idx" ON "customer_grn_rolls"("rollKey");

-- AddForeignKey
ALTER TABLE "lots" ADD CONSTRAINT "lots_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "lots" ADD CONSTRAINT "lots_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_grn_lines" ADD CONSTRAINT "customer_grn_lines_lotId_fkey" FOREIGN KEY ("lotId") REFERENCES "lots"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Their own series, JWLOT, for every company, restarting each financial
-- year; any already set up is kept. Not the LOT series purchase receipts'
-- lots count from, which this leaves alone.
INSERT INTO number_series (id, "companyId", "docType", prefix, separator, "financialYear", "lastNumber", padding, "isActive")
SELECT 'jw-lot-series-' || md5(c.id), c.id, 'JWLOT', 'JWLOT', '-', COALESCE(c."currentFY", ''), 0, 5, true
FROM company c
WHERE NOT EXISTS (SELECT 1 FROM number_series n WHERE n."companyId"=c.id AND n."docType"='JWLOT');
