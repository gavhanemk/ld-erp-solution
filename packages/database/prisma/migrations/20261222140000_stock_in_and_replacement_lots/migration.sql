-- Every way new stock comes in gives each material its own unique lot (22 Dec 2026, the owner: "all lot numbers
-- generated and future generation should be completely unique, no two lot numbers should conflict").
--
-- A stock-in (no purchase order), when it is approved, takes its own lot from the SILOT series (SILOT-2627-00001),
-- and each material on it a lot under that (SILOT-2627-00001-01) in the lots register. A supplier's debit note that
-- brings replacement goods in does the same from the RPLOT series (RPLOT-2627-00001-01). Their stickers carry the
-- lot. Nothing is renumbered: stock that came in before keeps what it has.

-- AlterTable
ALTER TABLE "stock_adjustments" ADD COLUMN IF NOT EXISTS "lotNo" TEXT;
ALTER TABLE "stock_adjustments" ADD COLUMN IF NOT EXISTS "lotSeq" INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX IF NOT EXISTS "stock_adjustments_lotNo_key" ON "stock_adjustments"("lotNo");

ALTER TABLE "purchase_notes" ADD COLUMN IF NOT EXISTS "lotNo" TEXT;
ALTER TABLE "purchase_notes" ADD COLUMN IF NOT EXISTS "lotSeq" INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_notes_lotNo_key" ON "purchase_notes"("lotNo");

-- The two series, for every company, restarting each financial year like JWLOT and OPLOT.
INSERT INTO number_series (id, "companyId", "docType", prefix, separator, "financialYear", "lastNumber", padding, "isActive")
SELECT 'si-lot-series-' || md5(c.id), c.id, 'SILOT', 'SILOT', '-', COALESCE(c."currentFY", ''), 0, 5, true
FROM company c
WHERE NOT EXISTS (SELECT 1 FROM number_series n WHERE n."companyId" = c.id AND n."docType" = 'SILOT');

INSERT INTO number_series (id, "companyId", "docType", prefix, separator, "financialYear", "lastNumber", padding, "isActive")
SELECT 'rp-lot-series-' || md5(c.id), c.id, 'RPLOT', 'RPLOT', '-', COALESCE(c."currentFY", ''), 0, 5, true
FROM company c
WHERE NOT EXISTS (SELECT 1 FROM number_series n WHERE n."companyId" = c.id AND n."docType" = 'RPLOT');
