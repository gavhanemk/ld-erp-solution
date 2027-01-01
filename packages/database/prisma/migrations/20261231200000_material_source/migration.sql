-- Material source (31 Dec 2026, the owner: "Allow three options: Customer's Material, Our Material, Mixed Material"):
-- one choice on the sales order and the MO, a markup on our material billed, and the Materials tab's owner switch
-- saved on the MO. New enum and columns, empty or defaulted: every saved order reads as before. Safe to apply before
-- the code.

-- CreateEnum
CREATE TYPE "MaterialSource" AS ENUM ('CUSTOMER', 'OURS', 'MIXED');

-- AlterTable
ALTER TABLE "sales_orders" ADD COLUMN "materialSource" "MaterialSource",
ADD COLUMN "ownMaterialMarkupPct" DECIMAL(5,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "manufacturing_orders" ADD COLUMN "materialSource" "MaterialSource",
ADD COLUMN "materialSwaps" TEXT[] DEFAULT ARRAY[]::TEXT[];
