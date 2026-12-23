-- Opening stock gets system lots, and every lot is in one register (22 Dec 2026, the owner: "all lot numbers
-- generated and future generation should be completely unique, no two lot numbers should conflict").
--
-- An opening-stock entry gets its own lot from the OPLOT series (OPLOT-2627-00001) on save, as a Job Work In
-- receipt does from JWLOT; each material on it is a lot under that (OPLOT-2627-00001-01, -02), in the lots
-- register, whose lotNumber is unique. A lot typed on opening stock (an old ERP's, the supplier's) is no longer
-- the lot: it is kept beside it as the supplier lot, on the line and on its stickers. Purchase lots that came in
-- before the register (10 Dec 2026) are added to it. Nothing is renumbered: stock, ledger and stickers keep
-- their lots as they are.

-- AlterTable
ALTER TABLE "opening_stocks" ADD COLUMN IF NOT EXISTS "lotNo" TEXT;
ALTER TABLE "opening_stocks" ADD COLUMN IF NOT EXISTS "lotSeq" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS "opening_stocks_lotNo_idx" ON "opening_stocks"("lotNo");

ALTER TABLE "opening_stock_lines" ADD COLUMN IF NOT EXISTS "supplierLot" TEXT;
ALTER TABLE "stock_packages" ADD COLUMN IF NOT EXISTS "supplierLot" TEXT;

-- The OPLOT series, for every company, restarting each financial year like JWLOT.
INSERT INTO number_series (id, "companyId", "docType", prefix, separator, "financialYear", "lastNumber", padding, "isActive")
SELECT 'op-lot-series-' || md5(c.id), c.id, 'OPLOT', 'OPLOT', '-', COALESCE(c."currentFY", ''), 0, 5, true
FROM company c
WHERE NOT EXISTS (SELECT 1 FROM number_series n WHERE n."companyId"=c.id AND n."docType"='OPLOT');

-- A lot typed on opening stock before today is its supplier lot (it stays where it was too: nothing renumbered).
UPDATE "opening_stock_lines" SET "supplierLot" = "lotNo" WHERE "lotNo" IS NOT NULL AND "supplierLot" IS NULL;
UPDATE "stock_packages" SET "supplierLot" = "lotNo" WHERE "sourceType" = 'OPENING' AND "lotNo" IS NOT NULL AND "supplierLot" IS NULL;

-- Purchase lots from before the register: one row each, from their receipt lines (one material a lot; a number
-- shared by two materials, which never happens, is left out rather than guessed).
INSERT INTO "lots" (id, "lotNumber", "itemId", qty, "rollCount", "nextRollNo", "sourceType", "sourceId", "createdAt")
SELECT 'grn-lot-' || md5(l."batchNumber"), l."batchNumber", min(l."itemId"), sum(l."acceptedQty"),
       COALESCE((SELECT count(*) FROM "grn_rolls" r WHERE r."lineId" = ANY(array_agg(l.id))), 0)::int,
       COALESCE((SELECT max(r."rollNo") FROM "grn_rolls" r WHERE r."lineId" = ANY(array_agg(l.id))), 0)::int + 1,
       'GRN', min(l."grnId"), min(g."createdAt")
FROM "grn_lines" l
JOIN "grn" g ON g.id = l."grnId"
WHERE l."batchNumber" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "lots" x WHERE x."lotNumber" = l."batchNumber")
GROUP BY l."batchNumber"
HAVING count(DISTINCT l."itemId") = 1;

UPDATE "grn_lines" l SET "lotId" = x.id
FROM "lots" x
WHERE l."lotId" IS NULL AND l."batchNumber" = x."lotNumber" AND x."sourceType" = 'GRN';
