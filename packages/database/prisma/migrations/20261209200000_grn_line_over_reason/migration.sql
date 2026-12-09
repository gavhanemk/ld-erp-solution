-- A reason per over-received line (9 Dec 2026). Additive only: one optional column.

-- AlterTable
ALTER TABLE "grn_lines" ADD COLUMN "overReceiptReason" TEXT;
