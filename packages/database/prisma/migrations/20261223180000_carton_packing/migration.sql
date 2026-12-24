-- Cartons packed at the Packing step (23 Dec 2026; docs/superpowers/specs/2026-12-23-barcode-labelling-packing-design.md
-- 7.3, 8, 13.3-13.4): carton statuses Open and Empty; on a carton its MO, its finished-goods receipt, whether it was
-- packed at the step, weights and whose goods (ours or a customer's); a taken-out count per carton line; carton moves
-- (pieces taken out, the carton moved whole); and the carton a garment tag is sealed in. New columns have defaults or
-- are empty, and one new table: no existing row changes.

-- CreateEnum
CREATE TYPE "FgCartonMoveKind" AS ENUM ('TAKE_OUT', 'MOVE');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "FgCartonStatus" ADD VALUE 'OPEN';
ALTER TYPE "FgCartonStatus" ADD VALUE 'EMPTY';

-- AlterTable
ALTER TABLE "garments" ADD COLUMN     "cartonId" TEXT;

-- AlterTable
ALTER TABLE "fg_cartons" ADD COLUMN     "fgReceiptId" TEXT,
ADD COLUMN     "grossKg" DECIMAL(10,2),
ADD COLUMN     "moId" TEXT,
ADD COLUMN     "netKg" DECIMAL(10,2),
ADD COLUMN     "ownerCustomerId" TEXT,
ADD COLUMN     "ownership" "StockOwnership" NOT NULL DEFAULT 'OWNED',
ADD COLUMN     "packedAtStep" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "fg_carton_lines" ADD COLUMN     "outQty" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "fg_carton_moves" (
    "id" TEXT NOT NULL,
    "cartonId" TEXT NOT NULL,
    "kind" "FgCartonMoveKind" NOT NULL,
    "lines" JSONB,
    "garmentCodes" TEXT[],
    "fromWarehouseId" TEXT,
    "toWarehouseId" TEXT,
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fg_carton_moves_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "fg_carton_moves_cartonId_idx" ON "fg_carton_moves"("cartonId");

-- CreateIndex
CREATE INDEX "garments_cartonId_idx" ON "garments"("cartonId");

-- CreateIndex
CREATE UNIQUE INDEX "fg_cartons_fgReceiptId_key" ON "fg_cartons"("fgReceiptId");

-- CreateIndex
CREATE INDEX "fg_cartons_moId_idx" ON "fg_cartons"("moId");

-- CreateIndex
CREATE INDEX "fg_cartons_ownerCustomerId_idx" ON "fg_cartons"("ownerCustomerId");

-- AddForeignKey
ALTER TABLE "garments" ADD CONSTRAINT "garments_cartonId_fkey" FOREIGN KEY ("cartonId") REFERENCES "fg_cartons"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fg_cartons" ADD CONSTRAINT "fg_cartons_moId_fkey" FOREIGN KEY ("moId") REFERENCES "manufacturing_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fg_cartons" ADD CONSTRAINT "fg_cartons_fgReceiptId_fkey" FOREIGN KEY ("fgReceiptId") REFERENCES "finished_goods_receipts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fg_cartons" ADD CONSTRAINT "fg_cartons_ownerCustomerId_fkey" FOREIGN KEY ("ownerCustomerId") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fg_carton_moves" ADD CONSTRAINT "fg_carton_moves_cartonId_fkey" FOREIGN KEY ("cartonId") REFERENCES "fg_cartons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fg_carton_moves" ADD CONSTRAINT "fg_carton_moves_fromWarehouseId_fkey" FOREIGN KEY ("fromWarehouseId") REFERENCES "warehouses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fg_carton_moves" ADD CONSTRAINT "fg_carton_moves_toWarehouseId_fkey" FOREIGN KEY ("toWarehouseId") REFERENCES "warehouses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fg_carton_moves" ADD CONSTRAINT "fg_carton_moves_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
