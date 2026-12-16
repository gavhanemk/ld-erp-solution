-- BOMs: who made each one, and who changed it last — shown beside the
-- existing approved-by and priced-by fields. Additive only: two empty
-- columns, their foreign keys, and backfilled from the audit log, which has
-- recorded every BOM create/update/approve/price/copy/delete from day one
-- (same move as 20261020100000_routing_fabric_and_editor for routings).

-- AlterTable
ALTER TABLE "bom" ADD COLUMN     "createdById" TEXT,
ADD COLUMN     "updatedById" TEXT;

-- AddForeignKey
ALTER TABLE "bom" ADD CONSTRAINT "bom_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bom" ADD CONSTRAINT "bom_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Who made it: the person on its CREATE entry in the audit log.
UPDATE "bom" b
SET "createdById" = a."userId"
FROM (
    SELECT DISTINCT ON ("entityId") "entityId", "userId"
    FROM "audit_logs"
    WHERE "entityType" = 'BOM' AND "action" = 'CREATE'
    ORDER BY "entityId", "createdAt" ASC
) a
WHERE a."entityId" = b."id";

-- Who changed it last: the person on its latest entry, whatever it was.
UPDATE "bom" b
SET "updatedById" = a."userId"
FROM (
    SELECT DISTINCT ON ("entityId") "entityId", "userId"
    FROM "audit_logs"
    WHERE "entityType" = 'BOM'
    ORDER BY "entityId", "createdAt" DESC
) a
WHERE a."entityId" = b."id";
