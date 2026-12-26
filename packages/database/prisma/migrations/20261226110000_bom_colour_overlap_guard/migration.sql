-- The uniqueness rule on bom (styleId, color, version) only checks a BOM's
-- FIRST colour, not its full colors[] list (26 Dec 2026 BOM audit): today's
-- routes close this with an advisory lock before every save, so it has never
-- happened in practice, but the database itself does not stop two BOM rows
-- of the same style and version from sharing a colour, e.g. a direct script.
-- A trigger closes it properly: no two rows of one style and version may
-- share a colour. Colourless BOMs (made before colour was recorded) are left
-- alone — that group's own rule already lives in the application.

CREATE OR REPLACE FUNCTION "bom_no_colour_overlap"() RETURNS trigger
LANGUAGE plpgsql
SET search_path FROM CURRENT
AS $$
DECLARE
  mine text[];
  clash RECORD;
BEGIN
  mine := ARRAY(
    SELECT DISTINCT lower(trim(c))
    FROM unnest(array_remove(ARRAY[NEW.color] || NEW.colors, NULL)) AS c
    WHERE trim(c) <> ''
  );
  IF array_length(mine, 1) IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT b.id, b.version INTO clash
  FROM "bom" b
  WHERE b."styleId" = NEW."styleId"
    AND b.version = NEW.version
    AND b.id <> NEW.id
    AND EXISTS (
      SELECT 1 FROM unnest(array_remove(ARRAY[b.color] || b.colors, NULL)) AS oc
      WHERE lower(trim(oc)) = ANY(mine)
    );

  IF clash.id IS NOT NULL THEN
    -- Plain raise_exception (P0001), not unique_violation: Prisma replaces a
    -- unique_violation's own message with its generic "Unique constraint
    -- failed", which would hide which BOM it clashed with.
    RAISE EXCEPTION 'Another BOM (%) already has version % for one of these colours', clash.id, clash.version;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "bom_no_colour_overlap"
  BEFORE INSERT OR UPDATE OF "styleId", "version", "color", "colors" ON "bom"
  FOR EACH ROW EXECUTE FUNCTION "bom_no_colour_overlap"();
