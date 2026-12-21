-- Each colour's cost, and its own price when it has one, on a BOM whose lines
-- differ by colour (21 Dec 2026). Written with the BOM only when some line is
-- for particular colours; a BOM with none has no rows, and its own totals and
-- selling price stay every colour's.
--
-- Additive only: a new, empty table. Nothing existing is read or changed.

-- CreateTable
CREATE TABLE "bom_colour_costs" (
    "id" TEXT NOT NULL,
    "bomId" TEXT NOT NULL,
    "colour" TEXT NOT NULL,
    "materialCost" DECIMAL(10,2),
    "costPerPiece" DECIMAL(10,2),
    "marginPercent" DECIMAL(5,2),
    "sellingPrice" DECIMAL(10,2),
    "pricedById" TEXT,
    "pricedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "bom_colour_costs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "bom_colour_costs_bomId_colour_key" ON "bom_colour_costs"("bomId", "colour");

-- AddForeignKey
ALTER TABLE "bom_colour_costs" ADD CONSTRAINT "bom_colour_costs_bomId_fkey" FOREIGN KEY ("bomId") REFERENCES "bom"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bom_colour_costs" ADD CONSTRAINT "bom_colour_costs_pricedById_fkey" FOREIGN KEY ("pricedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
