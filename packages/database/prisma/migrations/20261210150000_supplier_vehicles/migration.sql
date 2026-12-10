-- Vehicle numbers kept per supplier (owner, 10 Dec 2026). Additive: one new table,
-- filled once from the vehicle numbers already on goods receipts, so nothing typed
-- before is lost. One row per vehicle per supplier, matched on letters and digits.

-- CreateTable
CREATE TABLE "supplier_vehicles" (
    "id" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "vehicleNo" TEXT NOT NULL,
    "vehicleKey" TEXT NOT NULL,
    "useCount" INTEGER NOT NULL DEFAULT 1,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT,

    CONSTRAINT "supplier_vehicles_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "supplier_vehicles_supplierId_lastUsedAt_idx" ON "supplier_vehicles"("supplierId", "lastUsedAt");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_vehicles_supplierId_vehicleKey_key" ON "supplier_vehicles"("supplierId", "vehicleKey");

-- AddForeignKey
ALTER TABLE "supplier_vehicles" ADD CONSTRAINT "supplier_vehicles_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The vehicles already on receipts, per supplier: written as most recently
-- written (in capitals, single spaces), counted across every receipt.
INSERT INTO "supplier_vehicles" ("id", "supplierId", "vehicleNo", "vehicleKey", "useCount", "lastUsedAt", "createdAt")
SELECT
    'sv' || substr(md5(v."supplierId" || '|' || v.key), 1, 23),
    v."supplierId",
    (array_agg(v.shown ORDER BY v."grnDate" DESC, v."createdAt" DESC))[1],
    v.key,
    count(*)::int,
    max(v."grnDate"),
    min(v."createdAt")
FROM (
    SELECT
        po."supplierId",
        upper(regexp_replace(g."vehicleNo", '[^A-Za-z0-9]', '', 'g')) AS key,
        regexp_replace(upper(btrim(g."vehicleNo")), '\s+', ' ', 'g') AS shown,
        g."grnDate",
        g."createdAt"
    FROM "grn" g
    JOIN "purchase_orders" po ON po."id" = g."poId"
    WHERE g."vehicleNo" IS NOT NULL
) v
WHERE v.key <> ''
GROUP BY v."supplierId", v.key
ON CONFLICT ("supplierId", "vehicleKey") DO NOTHING;
