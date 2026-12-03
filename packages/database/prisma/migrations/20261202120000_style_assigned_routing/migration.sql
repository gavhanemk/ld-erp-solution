-- A style can follow a shared routing (one made for a garment type, or for any
-- style) in place of its garment type's: chosen on the style, or assigned in
-- bulk (2 Dec 2026). Additive only: every existing style keeps it empty and
-- goes on following its own routing, else its garment type's, else any style's.

-- AlterTable
ALTER TABLE "styles" ADD COLUMN     "assignedRoutingId" TEXT;

-- CreateIndex
CREATE INDEX "styles_assignedRoutingId_idx" ON "styles"("assignedRoutingId");

-- AddForeignKey
ALTER TABLE "styles" ADD CONSTRAINT "styles_assignedRoutingId_fkey" FOREIGN KEY ("assignedRoutingId") REFERENCES "routings"("id") ON DELETE SET NULL ON UPDATE CASCADE;
