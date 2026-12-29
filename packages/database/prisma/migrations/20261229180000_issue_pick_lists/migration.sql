-- An issue list taken to the racks on the store phone (29 Dec 2026, the owner: one consolidated Issue QR, a link to
-- the selected issue). The QR carries only the list's id, so it stays small for any number of stickers.
-- Adds only: one new table. Safe to apply before the code.

-- CreateTable
CREATE TABLE "issue_pick_lists" (
    "id" TEXT NOT NULL,
    "mrId" TEXT NOT NULL,
    "body" JSONB NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "issuedAt" TIMESTAMP(3),

    CONSTRAINT "issue_pick_lists_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "issue_pick_lists_mrId_idx" ON "issue_pick_lists"("mrId");

-- AddForeignKey
ALTER TABLE "issue_pick_lists" ADD CONSTRAINT "issue_pick_lists_mrId_fkey" FOREIGN KEY ("mrId") REFERENCES "material_requisitions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
