-- A cancelled manufacturing order can be put back as it was (Undo cancel), or
-- deleted to the recycle bin. Adds only.

-- AlterTable
ALTER TABLE "manufacturing_orders" ADD COLUMN     "cancelledFromStatus" "MOStatus",
ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "deletedById" TEXT;
