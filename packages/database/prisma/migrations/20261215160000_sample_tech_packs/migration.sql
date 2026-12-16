-- A sample's tech pack (owner, 15 Dec 2026): the request's draft (version 0)
-- and its made versions (1, 2…), each made version keeping its PDF in the
-- sample's Files.
--
-- Additive only: one new table with links to sample requests, rounds and
-- files; nothing existing changes. Safe to apply before the code.

-- CreateTable
CREATE TABLE "sample_tech_packs" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "roundId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "content" JSONB NOT NULL,
    "printed" JSONB,
    "attachmentId" TEXT,
    "madeById" TEXT,
    "madeByName" TEXT,
    "madeAt" TIMESTAMP(3),
    "updatedByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "sample_tech_packs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sample_tech_packs_attachmentId_key" ON "sample_tech_packs"("attachmentId");

-- CreateIndex
CREATE INDEX "sample_tech_packs_roundId_idx" ON "sample_tech_packs"("roundId");

-- CreateIndex
CREATE UNIQUE INDEX "sample_tech_packs_requestId_version_key" ON "sample_tech_packs"("requestId", "version");

-- AddForeignKey
ALTER TABLE "sample_tech_packs" ADD CONSTRAINT "sample_tech_packs_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "sample_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sample_tech_packs" ADD CONSTRAINT "sample_tech_packs_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "sample_rounds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sample_tech_packs" ADD CONSTRAINT "sample_tech_packs_attachmentId_fkey" FOREIGN KEY ("attachmentId") REFERENCES "sample_attachments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
