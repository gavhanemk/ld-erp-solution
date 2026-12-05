-- Wash care becomes a list in Masters → Dropdown Lists (5 Dec 2026). The 14
-- that were built in go into it, each with the symbol it printed, in the order
-- the style form showed them. One already there under the same name (any case)
-- is left as it is, not duplicated.
INSERT INTO "dropdown_values" ("id", "list", "label", "behavesAs", "sortOrder", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, 'WASH_CARE', v.label, v.code, v.n, true, now(), now()
FROM (VALUES
  ('WASH_30', 'Machine wash 30°', 1),
  ('WASH_40', 'Machine wash 40°', 2),
  ('HAND_WASH', 'Hand wash', 3),
  ('NO_WASH', 'Do not wash', 4),
  ('NO_BLEACH', 'Do not bleach', 5),
  ('TUMBLE_LOW', 'Tumble dry low', 6),
  ('NO_TUMBLE', 'Do not tumble dry', 7),
  ('LINE_DRY', 'Line dry', 8),
  ('DRY_SHADE', 'Dry in shade', 9),
  ('IRON_LOW', 'Iron low', 10),
  ('IRON_MED', 'Iron medium', 11),
  ('NO_IRON', 'Do not iron', 12),
  ('DRY_CLEAN', 'Dry clean', 13),
  ('NO_DRY_CLEAN', 'Do not dry clean', 14)
) AS v(code, label, n)
WHERE NOT EXISTS (
  SELECT 1 FROM "dropdown_values" d
  WHERE d."list" = 'WASH_CARE' AND lower(d."label") = lower(v.label)
);

-- A style keeps the names now, as it keeps its collar and fit: each old code
-- (WASH_30) becomes its name (Machine wash 30°), in the same order. Anything
-- else is kept as it is; the same one twice is kept once. Only styles that
-- still hold an old code are touched, so running this again changes nothing.
UPDATE "styles" s
SET "washCare" = (
  SELECT array_agg(x.name ORDER BY x.i)
  FROM (
    SELECT DISTINCT ON (lower(COALESCE(m.label, e.v))) COALESCE(m.label, e.v) AS name, e.i
    FROM unnest(s."washCare") WITH ORDINALITY AS e(v, i)
    LEFT JOIN (VALUES
      ('WASH_30', 'Machine wash 30°'),
      ('WASH_40', 'Machine wash 40°'),
      ('HAND_WASH', 'Hand wash'),
      ('NO_WASH', 'Do not wash'),
      ('NO_BLEACH', 'Do not bleach'),
      ('TUMBLE_LOW', 'Tumble dry low'),
      ('NO_TUMBLE', 'Do not tumble dry'),
      ('LINE_DRY', 'Line dry'),
      ('DRY_SHADE', 'Dry in shade'),
      ('IRON_LOW', 'Iron low'),
      ('IRON_MED', 'Iron medium'),
      ('NO_IRON', 'Do not iron'),
      ('DRY_CLEAN', 'Dry clean'),
      ('NO_DRY_CLEAN', 'Do not dry clean')
    ) AS m(code, label) ON m.code = e.v
    ORDER BY lower(COALESCE(m.label, e.v)), e.i
  ) x
)
WHERE s."washCare" && ARRAY[
  'WASH_30', 'WASH_40', 'HAND_WASH', 'NO_WASH', 'NO_BLEACH', 'TUMBLE_LOW', 'NO_TUMBLE',
  'LINE_DRY', 'DRY_SHADE', 'IRON_LOW', 'IRON_MED', 'NO_IRON', 'DRY_CLEAN', 'NO_DRY_CLEAN'
]::text[];
