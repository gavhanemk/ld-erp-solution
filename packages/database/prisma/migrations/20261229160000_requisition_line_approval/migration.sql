-- One requisition, a status on each material (29 Dec 2026, the owner: "make it sap like"): each line approved, waiting
-- or refused on its own, with who decided and when. Adds columns only; every existing line takes its requisition's
-- status (and its decider, date and refusal reason), so nothing changes for requisitions already decided.

-- AlterTable
ALTER TABLE "material_requisition_lines" ADD COLUMN "approval" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
ADD COLUMN "decidedById" TEXT,
ADD COLUMN "decidedAt" TIMESTAMP(3),
ADD COLUMN "refuseReason" TEXT;

-- Existing lines: their requisition's decision.
UPDATE "material_requisition_lines" AS l
SET "approval" = m."status", "decidedById" = m."approvedById", "decidedAt" = m."approvedAt"
FROM "material_requisitions" AS m
WHERE l."mrId" = m."id" AND m."status" = 'APPROVED';

UPDATE "material_requisition_lines" AS l
SET "approval" = m."status", "decidedById" = m."approvedById", "decidedAt" = m."approvedAt", "refuseReason" = m."rejectionReason"
FROM "material_requisitions" AS m
WHERE l."mrId" = m."id" AND m."status" = 'REJECTED';

-- CreateIndex
CREATE INDEX "material_requisition_lines_approval_idx" ON "material_requisition_lines"("approval");

-- AddForeignKey
ALTER TABLE "material_requisition_lines" ADD CONSTRAINT "material_requisition_lines_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
