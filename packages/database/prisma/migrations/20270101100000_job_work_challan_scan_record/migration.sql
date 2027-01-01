-- The job work delivery challan (1 Jan 2027): how each sticker went out — scanned, or added by hand with the reason
-- picked — and why a line's quantity went with no sticker when its stock is kept on stickers. Nullable columns only:
-- a challan saved before reads as before ("not recorded"). Safe to apply before the code.

-- AlterTable
ALTER TABLE "job_work_challan_rolls" ADD COLUMN "scanned" BOOLEAN,
ADD COLUMN "manualReason" TEXT;

-- AlterTable
ALTER TABLE "job_work_challan_lines" ADD COLUMN "manualReason" TEXT;
