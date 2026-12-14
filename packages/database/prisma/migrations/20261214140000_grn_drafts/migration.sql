-- Save draft for Receive goods and Book GRN (docs/superpowers/specs/2026-12-12-grn-drafts-design.md,
-- owner 14 Dec 2026). A draft is what was typed, kept apart from the receipts: a new table only, so
-- nothing that reads receipts (PO figures, stock, lots, stickers, bills, reports) can count one.
-- Additive: no existing row changes. Rollback: drop the table and the type; no receipt depends on it.

-- CreateEnum
CREATE TYPE "GrnDraftKind" AS ENUM ('RECEIVE', 'BOOK');

-- CreateTable
CREATE TABLE "grn_drafts" (
    "id" TEXT NOT NULL,
    "kind" "GrnDraftKind" NOT NULL,
    "supplierId" TEXT NOT NULL,
    "poIds" TEXT[],
    "challanNo" TEXT,
    "payload" JSONB NOT NULL,
    "createdById" TEXT NOT NULL,
    "updatedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "grn_drafts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "grn_drafts_supplierId_idx" ON "grn_drafts"("supplierId");

-- AddForeignKey
ALTER TABLE "grn_drafts" ADD CONSTRAINT "grn_drafts_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grn_drafts" ADD CONSTRAINT "grn_drafts_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "grn_drafts" ADD CONSTRAINT "grn_drafts_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
