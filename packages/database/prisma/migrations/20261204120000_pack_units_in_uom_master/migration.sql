-- Bundle, Carton, Bag and Packet in the Units of Measure master, so "Packed as"
-- on Receive goods, which now lists that master, still offers every choice it
-- had before. Whole-number units. A unit already there under the same name,
-- its plural or the same symbol (any case) is left as it is, not duplicated.
INSERT INTO "uom" ("id", "name", "symbol", "isActive", "decimalPlaces")
SELECT gen_random_uuid()::text, v.name, v.symbol, true, 0
FROM (VALUES ('Bundle', 'bdl'), ('Carton', 'ctn'), ('Bag', 'bag'), ('Packet', 'pkt')) AS v(name, symbol)
WHERE NOT EXISTS (
  SELECT 1 FROM "uom" u
  WHERE lower(u."name") IN (lower(v.name), lower(v.name) || 's')
     OR lower(u."symbol") = lower(v.symbol)
);
