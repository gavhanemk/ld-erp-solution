-- A style's fabric as the Raw Materials item it is made of (2 Dec 2026).
-- Optional: styles from before keep their typed fabricType until one is picked.
-- AlterTable
ALTER TABLE "styles" ADD COLUMN "fabricItemId" TEXT;

-- CreateIndex
CREATE INDEX "styles_fabricItemId_idx" ON "styles"("fabricItemId");

-- AddForeignKey
ALTER TABLE "styles" ADD CONSTRAINT "styles_fabricItemId_fkey" FOREIGN KEY ("fabricItemId") REFERENCES "items"("id") ON DELETE SET NULL ON UPDATE CASCADE;
