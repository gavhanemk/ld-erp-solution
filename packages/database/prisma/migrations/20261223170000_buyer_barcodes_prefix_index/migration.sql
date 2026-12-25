-- Customers' barcodes found by their start in Track & Trace (23 Dec 2026): the barcode index rebuilt with
-- text_pattern_ops, so a "starts with" search uses it whatever the database's sorting. The same index, same name;
-- no table or row changes. Runs after 20261223160000_buyer_barcodes.

-- DropIndex
DROP INDEX "buyer_barcodes_barcode_idx";

-- CreateIndex
CREATE INDEX "buyer_barcodes_barcode_idx" ON "buyer_barcodes"("barcode" text_pattern_ops);
