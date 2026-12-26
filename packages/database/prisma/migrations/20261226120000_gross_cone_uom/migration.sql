-- Gross and Cone in the Units of Measure master (26 Dec 2026 audit): buttons
-- and other small trims are bought by the gross (144 pieces), and thread by
-- the cone. Whole-number units, added the same idempotent way as the earlier
-- pack units so nothing already on the master is duplicated.
INSERT INTO "uom" ("id", "name", "symbol", "isActive", "decimalPlaces")
SELECT gen_random_uuid()::text, v.name, v.symbol, true, 0
FROM (VALUES ('Gross', 'grs'), ('Cone', 'cone')) AS v(name, symbol)
WHERE NOT EXISTS (
  SELECT 1 FROM "uom" u
  WHERE lower(u."name") IN (lower(v.name), lower(v.name) || 's')
     OR lower(u."symbol") = lower(v.symbol)
);
