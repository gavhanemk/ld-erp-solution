-- Material ready by stage (26 Dec 2026, the owner): each BOM item's stage and whether it must be issued before work,
-- and the Material pending allowances (work recorded beyond the material issued, allowed with a reason). Adds only:
-- two columns on bom_lines (one nullable, one defaulting to true) and one new table. Safe to apply before the code.

-- AlterTable
ALTER TABLE "bom_lines" ADD COLUMN "stageOperationId" TEXT,
ADD COLUMN "mustIssue" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "material_pending" (
    "id" TEXT NOT NULL,
    "moId" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "color" TEXT,
    "sizeId" TEXT,
    "shortQty" DECIMAL(12,3) NOT NULL,
    "pieces" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "allowedById" TEXT,
    "vendorId" TEXT,
    "eventId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "clearedAt" TIMESTAMP(3),

    CONSTRAINT "material_pending_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "material_pending_moId_clearedAt_idx" ON "material_pending"("moId", "clearedAt");

-- CreateIndex
CREATE INDEX "material_pending_stepId_idx" ON "material_pending"("stepId");

-- AddForeignKey
ALTER TABLE "bom_lines" ADD CONSTRAINT "bom_lines_stageOperationId_fkey" FOREIGN KEY ("stageOperationId") REFERENCES "operations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "material_pending" ADD CONSTRAINT "material_pending_moId_fkey" FOREIGN KEY ("moId") REFERENCES "manufacturing_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "material_pending" ADD CONSTRAINT "material_pending_stepId_fkey" FOREIGN KEY ("stepId") REFERENCES "mo_steps"("id") ON DELETE CASCADE ON UPDATE CASCADE;
