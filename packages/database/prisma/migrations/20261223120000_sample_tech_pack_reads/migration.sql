-- Every read of a buyer's tech pack by an AI model is kept (22 Dec 2026): what
-- the model said (`result`), what the person ticked (`checklistDone`) and, once
-- Fill has run, exactly what it wrote (`applied`). Opening a read again costs
-- nothing, and the two sit side by side to show what was said and what was
-- accepted. Read again adds a row; a read is filled once.
--
-- Its rows go with the file they read (detached) and with the request (deleted).
--
-- Additive only: a new, empty table. Nothing existing is read or changed. Safe
-- to apply before the code.

-- CreateTable
CREATE TABLE "sample_tech_pack_reads" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "attachmentId" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "result" JSONB NOT NULL,
    "checklistDone" JSONB NOT NULL DEFAULT '[]',
    "applied" JSONB,
    "costUsd" DECIMAL(10,6),
    "seconds" INTEGER NOT NULL,
    "readById" TEXT NOT NULL,
    "readByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "appliedAt" TIMESTAMP(3),
    "appliedByName" TEXT,

    CONSTRAINT "sample_tech_pack_reads_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sample_tech_pack_reads_requestId_idx" ON "sample_tech_pack_reads"("requestId");

-- CreateIndex
CREATE INDEX "sample_tech_pack_reads_attachmentId_createdAt_idx" ON "sample_tech_pack_reads"("attachmentId", "createdAt");

-- AddForeignKey
ALTER TABLE "sample_tech_pack_reads" ADD CONSTRAINT "sample_tech_pack_reads_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "sample_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sample_tech_pack_reads" ADD CONSTRAINT "sample_tech_pack_reads_attachmentId_fkey" FOREIGN KEY ("attachmentId") REFERENCES "sample_attachments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
