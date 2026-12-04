-- An item's "Sticker package" and a category's "Usual package", picked from
-- Units of Measure: the unit's name ("Lump"), with packType following from it.
ALTER TABLE "items" ADD COLUMN IF NOT EXISTS "packUnit" TEXT;
ALTER TABLE "item_categories" ADD COLUMN IF NOT EXISTS "packUnit" TEXT;

-- What is set today keeps showing: Roll, Box, Carton, Bag, Bundle and Packet
-- get that unit's name. "Other" has no name to give and stays blank, its
-- stickers working as before.
UPDATE "items" SET "packUnit" = initcap(lower("packType"::text))
 WHERE "packType" IS NOT NULL AND "packType" <> 'OTHER' AND "packUnit" IS NULL;
UPDATE "item_categories" SET "packUnit" = initcap(lower("packType"::text))
 WHERE "packType" IS NOT NULL AND "packType" <> 'OTHER' AND "packUnit" IS NULL;
