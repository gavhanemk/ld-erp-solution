-- Book GRN (docs/superpowers/specs/2026-12-11-book-grn-multi-po-design.md, owner 11 Dec 2026):
-- one goods receipt may hold lines from several POs of one supplier. Each GRN line already
-- points at the PO line it receives (grn_lines."poLineId"), so a receipt's POs are read
-- from its lines; the receipt's own PO is kept only when there is exactly one.

-- 1. The receipt's own PO becomes optional: filled for a single-PO receipt (every one so
--    far), empty for a receipt against several. The foreign key stays ON DELETE RESTRICT.
ALTER TABLE "grn" ALTER COLUMN "poId" DROP NOT NULL;

-- 2. A receipt gets a supplier of its own, the same for one PO or several. Filled from
--    each receipt's PO, then required.
ALTER TABLE "grn" ADD COLUMN "supplierId" TEXT;

UPDATE "grn" g
SET "supplierId" = p."supplierId"
FROM "purchase_orders" p
WHERE p.id = g."poId";

ALTER TABLE "grn" ALTER COLUMN "supplierId" SET NOT NULL;

ALTER TABLE "grn" ADD CONSTRAINT "grn_supplierId_fkey"
  FOREIGN KEY ("supplierId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "grn_supplierId_idx" ON "grn"("supplierId");

-- 3. A receipt saved without a supplier takes its PO's. The code running on live until
--    this change's deploy does not know the column and never sends it; without this every
--    Receive goods save would fail on NOT NULL between the migration and the merge. After
--    the deploy the code always sends it, so this only ever fills a gap.
CREATE OR REPLACE FUNCTION "grn_fill_supplier"() RETURNS trigger
LANGUAGE plpgsql
SET search_path FROM CURRENT
AS $$
BEGIN
  IF NEW."supplierId" IS NULL AND NEW."poId" IS NOT NULL THEN
    SELECT p."supplierId" INTO NEW."supplierId" FROM "purchase_orders" p WHERE p.id = NEW."poId";
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "grn_fill_supplier"
  BEFORE INSERT ON "grn"
  FOR EACH ROW EXECUTE FUNCTION "grn_fill_supplier"();

-- 4. One receipt lot per PO on a receipt (owner, 11 Dec 2026: "own lot per PO"):
--    P045-G012-L007-26-27 for PO-45's goods, P047-G012-L008-26-27 for PO-47's, with the
--    materials -01, -02 under each. lotSeq is the last material number given under it,
--    never given again.
CREATE TABLE "grn_po_lots" (
    "id" TEXT NOT NULL,
    "grnId" TEXT NOT NULL,
    "poId" TEXT NOT NULL,
    "lotNo" TEXT NOT NULL,
    "lotSeq" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "grn_po_lots_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "grn_po_lots_lotNo_key" ON "grn_po_lots"("lotNo");

CREATE UNIQUE INDEX "grn_po_lots_grnId_poId_key" ON "grn_po_lots"("grnId", "poId");

ALTER TABLE "grn_po_lots" ADD CONSTRAINT "grn_po_lots_grnId_fkey"
  FOREIGN KEY ("grnId") REFERENCES "grn"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "grn_po_lots" ADD CONSTRAINT "grn_po_lots_poId_fkey"
  FOREIGN KEY ("poId") REFERENCES "purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 5. Every receipt that already has a lot: its one PO's lot, as it is.
INSERT INTO "grn_po_lots" ("id", "grnId", "poId", "lotNo", "lotSeq")
SELECT gen_random_uuid()::text, g.id, g."poId", g."lotNo", g."lotSeq"
FROM "grn" g
WHERE g."lotNo" IS NOT NULL AND g."poId" IS NOT NULL;
