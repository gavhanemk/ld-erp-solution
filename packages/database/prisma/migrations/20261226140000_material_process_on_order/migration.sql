-- An item's process chosen on one order (26 Dec 2026, the owner), and material already issued handed over from one
-- department to another when it changes. Adds only: two new tables. Safe to apply before the code.

-- CreateTable
CREATE TABLE "mo_material_processes" (
    "id" TEXT NOT NULL,
    "moId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "bomDepartmentId" TEXT NOT NULL DEFAULT '',
    "operationId" TEXT NOT NULL,
    "changedById" TEXT NOT NULL,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mo_material_processes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "material_handovers" (
    "id" TEXT NOT NULL,
    "moId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "fromDepartmentId" TEXT NOT NULL,
    "toDepartmentId" TEXT NOT NULL,
    "qty" DECIMAL(12,3) NOT NULL,
    "reason" TEXT NOT NULL,
    "givenById" TEXT,
    "receivedById" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "material_handovers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "mo_material_processes_moId_itemId_bomDepartmentId_key" ON "mo_material_processes"("moId", "itemId", "bomDepartmentId");

-- CreateIndex
CREATE INDEX "material_handovers_moId_idx" ON "material_handovers"("moId");

-- AddForeignKey
ALTER TABLE "mo_material_processes" ADD CONSTRAINT "mo_material_processes_moId_fkey" FOREIGN KEY ("moId") REFERENCES "manufacturing_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "material_handovers" ADD CONSTRAINT "material_handovers_moId_fkey" FOREIGN KEY ("moId") REFERENCES "manufacturing_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
