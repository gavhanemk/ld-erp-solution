-- Every style gets its In House Brand and the style part of its product code (23 Dec 2026, the owner: "in style form
-- add one more field in house brand so we can get code from there"; docs/superpowers/specs/2026-12-23-barcode-
-- labelling-packing-design.md §7.1, §7.4).
--
-- A style made under a customer's brand (RAYMOND) is still one of ours to code: its In House Brand says which, and
-- its pieces' codes start with that brand's code (VHA-SH-2701-BL-M-000123). A style under one of our own brands has
-- that brand. The product code's style part (SH-2701) is the style code without its leading company or brand part,
-- worked out once and never changed. Both columns are filled here for every existing style.

-- AlterTable
ALTER TABLE "styles" ADD COLUMN IF NOT EXISTS "inHouseBrandId" TEXT;
ALTER TABLE "styles" ADD COLUMN IF NOT EXISTS "productCode" TEXT;

-- AddForeignKey
ALTER TABLE "styles" ADD CONSTRAINT "styles_inHouseBrandId_fkey" FOREIGN KEY ("inHouseBrandId") REFERENCES "brands"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "styles_inHouseBrandId_idx" ON "styles"("inHouseBrandId");

-- The style's In House Brand: its own brand where that is in-house, else the default in-house brand.
UPDATE "styles" s SET "inHouseBrandId" = s."brandId"
FROM "brands" b WHERE b.id = s."brandId" AND b.type <> 'CUSTOM' AND s."inHouseBrandId" IS NULL;
UPDATE "styles" s SET "inHouseBrandId" = (
  SELECT id FROM "brands" WHERE type <> 'CUSTOM' AND "isActive" ORDER BY "isDefault" DESC, "createdAt", id LIMIT 1)
WHERE s."inHouseBrandId" IS NULL;

-- product-code-backfill:start
-- The style part of the product code, made the same way as productCodeFor (packages/shared/src/pieceCode.ts),
-- oldest style first, so the earlier style keeps the short form.
DO $$
DECLARE
  st record;
  whole text;
  cand text;
  n int;
  take_off text[] := ARRAY(SELECT 'LDCM' UNION SELECT upper(code) FROM "brands" WHERE code IS NOT NULL);
BEGIN
  FOR st IN SELECT id, code FROM "styles" WHERE "productCode" IS NULL ORDER BY "createdAt", id LOOP
    whole := trim(both '-' from regexp_replace(regexp_replace(upper(regexp_replace(st.code, '\s+', '', 'g')), '[^A-Z0-9-]', '', 'g'), '-+', '-', 'g'));
    cand := CASE WHEN position('-' in whole) > 0 AND split_part(whole, '-', 1) = ANY (take_off)
                 THEN substring(whole from position('-' in whole) + 1) ELSE whole END;
    IF EXISTS (SELECT 1 FROM "styles" WHERE "productCode" = cand) THEN cand := whole; END IF;
    n := 2;
    WHILE EXISTS (SELECT 1 FROM "styles" WHERE "productCode" = cand) LOOP
      cand := whole || '-' || n;
      n := n + 1;
    END LOOP;
    UPDATE "styles" SET "productCode" = cand WHERE id = st.id;
  END LOOP;
END $$;
-- product-code-backfill:end

-- CreateIndex: last, so a duplicate could never have been written.
CREATE UNIQUE INDEX IF NOT EXISTS "styles_productCode_key" ON "styles"("productCode");
