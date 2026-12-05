-- A goods receipt's own lot (lib/lotNumber): P001-G004-L004-26-27, given when
-- it is saved, unique, never changed. Each material on it is an inventory lot
-- under it (P001-G004-L004-01-26-27) on grn_lines."batchNumber"; "lotSeq" is
-- the last material number given, so a number is never handed out twice.
-- Receipts already on the books are left empty here: they are numbered by a
-- later step of their own.
ALTER TABLE "grn" ADD COLUMN IF NOT EXISTS "lotNo" TEXT;
ALTER TABLE "grn" ADD COLUMN IF NOT EXISTS "lotSeq" INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX IF NOT EXISTS "grn_lotNo_key" ON "grn"("lotNo");
