-- A material not needed on one order (29 Dec 2026, the owner): the order stops asking for it and its stage stops
-- waiting for it, with the reason and who decided. Adds only: one new table. Safe to apply before the code.

-- CreateTable
CREATE TABLE "mo_material_not_needed" (
    "id" TEXT NOT NULL,
    "moId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "bomDepartmentId" TEXT NOT NULL DEFAULT '',
    "reason" TEXT NOT NULL,
    "markedById" TEXT NOT NULL,
    "markedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mo_material_not_needed_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "mo_material_not_needed_moId_itemId_bomDepartmentId_key" ON "mo_material_not_needed"("moId", "itemId", "bomDepartmentId");

-- AddForeignKey
ALTER TABLE "mo_material_not_needed" ADD CONSTRAINT "mo_material_not_needed_moId_fkey" FOREIGN KEY ("moId") REFERENCES "manufacturing_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
