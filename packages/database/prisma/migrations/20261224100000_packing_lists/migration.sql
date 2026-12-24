-- Dispatch and the packing list (24 Dec 2026; docs/superpowers/specs/2026-12-23-barcode-labelling-packing-design.md 9,
-- 13.5): a packing_lists table (one list a dispatched challan with cartons, with its own PL number, kept when
-- cancelled), when each carton was loaded on its challan (fg_cartons.loadedAt, its place in the list), and a PL
-- number series for every company that has none. New table and an empty column: no existing row changes.

-- CreateEnum
CREATE TYPE "PackingListStatus" AS ENUM ('ISSUED', 'CANCELLED');

-- AlterTable
ALTER TABLE "fg_cartons" ADD COLUMN     "loadedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "packing_lists" (
    "id" TEXT NOT NULL,
    "plNumber" TEXT NOT NULL,
    "financialYear" TEXT NOT NULL,
    "dcId" TEXT NOT NULL,
    "soId" TEXT,
    "status" "PackingListStatus" NOT NULL DEFAULT 'ISSUED',
    "snapshot" JSONB NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "issuedById" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelledById" TEXT,
    "cancelReason" TEXT,

    CONSTRAINT "packing_lists_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "packing_lists_plNumber_key" ON "packing_lists"("plNumber");

-- CreateIndex
CREATE UNIQUE INDEX "packing_lists_dcId_key" ON "packing_lists"("dcId");

-- CreateIndex
CREATE INDEX "packing_lists_soId_idx" ON "packing_lists"("soId");

-- AddForeignKey
ALTER TABLE "packing_lists" ADD CONSTRAINT "packing_lists_dcId_fkey" FOREIGN KEY ("dcId") REFERENCES "delivery_challans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "packing_lists" ADD CONSTRAINT "packing_lists_soId_fkey" FOREIGN KEY ("soId") REFERENCES "sales_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "packing_lists" ADD CONSTRAINT "packing_lists_issuedById_fkey" FOREIGN KEY ("issuedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "packing_lists" ADD CONSTRAINT "packing_lists_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A PL number series for every company that has none yet, like FGR/QT/RCPT (20261012130000).
INSERT INTO "number_series" (
  "id", "companyId", "docType", "prefix", "separator",
  "financialYear", "lastNumber", "padding", "isActive"
)
SELECT
  gen_random_uuid()::text,
  c."id",
  'PL',
  'PL',
  '-',
  COALESCE(NULLIF(c."currentFY", ''), '2627'),
  0,
  4,
  true
FROM "company" c
WHERE NOT EXISTS (
  SELECT 1 FROM "number_series" ns
  WHERE ns."companyId" = c."id" AND ns."docType" = 'PL'
);
