-- Job Work Out, Phase 3 review (docs/15 §14): one Receive back makes one receipt
-- per challan it settles; they share a receive number (JWB-2627-0001) for one
-- print, one look-up, and cancelling together. Adds a column and an index only;
-- receipts made before keep an empty receive number and stand alone.

-- AlterTable
ALTER TABLE "job_work_returns" ADD COLUMN "receiveNumber" TEXT;

-- CreateIndex
CREATE INDEX "job_work_returns_receiveNumber_idx" ON "job_work_returns"("receiveNumber");

-- The receive number's own series (JWB-2627-0001), for every company that has none.
INSERT INTO number_series (id, "companyId", "docType", prefix, separator, "financialYear", "lastNumber", padding, "isActive")
SELECT 'jwb-series-' || md5(c.id), c.id, 'JWB', 'JWB', '-', COALESCE(c."currentFY", ''), 0, 4, true
FROM company c
WHERE NOT EXISTS (SELECT 1 FROM number_series n WHERE n."companyId" = c.id AND n."docType" = 'JWB');
