-- Opening Stock count sheet (26 Dec 2026, the owner): a file's fingerprint on an entry (the same file is not
-- saved twice), why more was added to stock already counted, and drafts kept on the server. Adds only.

-- AlterTable
ALTER TABLE "opening_stocks" ADD COLUMN "fileHash" TEXT;

-- AlterTable
ALTER TABLE "opening_stock_lines" ADD COLUMN "addMoreReason" TEXT;

-- CreateTable
CREATE TABLE "opening_stock_drafts" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),
    "openingStockId" TEXT,

    CONSTRAINT "opening_stock_drafts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "opening_stocks_fileHash_idx" ON "opening_stocks"("fileHash");

-- CreateIndex
CREATE INDEX "opening_stock_drafts_kind_closedAt_idx" ON "opening_stock_drafts"("kind", "closedAt");
