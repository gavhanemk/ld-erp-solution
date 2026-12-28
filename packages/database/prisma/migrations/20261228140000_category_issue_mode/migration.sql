-- How each item category's stock is handed over on a requisition (28 Dec 2026, the owner): by QUANTITY — typed,
-- its stickers taken oldest first by themselves — or by SCAN of each sticker. Adds one column with a default, and
-- sets fabric (and stock whose rolls stay tracked on the floor) to SCAN. Safe to apply before the code.

-- CreateEnum
CREATE TYPE "IssueMode" AS ENUM ('QUANTITY', 'SCAN');

-- AlterTable
ALTER TABLE "item_categories" ADD COLUMN "issueMode" "IssueMode" NOT NULL DEFAULT 'QUANTITY';

-- Fabric and its sub-categories, and categories whose rolls stay tracked on the floor, are scanned roll by roll.
UPDATE "item_categories" c SET "issueMode" = 'SCAN'
WHERE c."trackOnFloor" = true
   OR c.name ILIKE '%fabric%'
   OR EXISTS (SELECT 1 FROM "item_categories" p WHERE p.id = c."parentId" AND (p.name ILIKE '%fabric%' OR p."trackOnFloor" = true));
