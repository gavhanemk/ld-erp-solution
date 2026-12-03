-- A customer's roll can be listed on Job Work In without its barcode or
-- metres (3 Dec 2026): receiving asks only what came; rolls get stickers after
-- QC approval. Relaxes two NOT NULLs only; every existing roll keeps its values.

-- AlterTable
ALTER TABLE "customer_grn_rolls" ALTER COLUMN "barcode" DROP NOT NULL,
ALTER COLUMN "meters" DROP NOT NULL;
