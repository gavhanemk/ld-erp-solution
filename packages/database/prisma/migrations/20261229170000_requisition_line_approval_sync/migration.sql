-- Each material's approval follows its requisition when code that knows only the requisition decides it (29 Dec 2026).
-- Live runs the code before "a status on each material" between 20261229160000 being applied and the new code going
-- live: a requisition approved or refused there would leave its materials waiting. This sets them the same, from the
-- requisition's own decider, date and reason. The new code decides the materials first (a requisition becomes approved
-- only with one approved material, refused only with none waiting), so for it this changes nothing. Adds a trigger only.

-- CreateFunction
CREATE OR REPLACE FUNCTION "mr_lines_follow_requisition"() RETURNS trigger
LANGUAGE plpgsql
SET search_path FROM CURRENT
AS $$
BEGIN
  IF OLD."status" = 'PENDING' AND NEW."status" = 'APPROVED'
     AND NOT EXISTS (SELECT 1 FROM "material_requisition_lines" WHERE "mrId" = NEW."id" AND "approval" = 'APPROVED') THEN
    UPDATE "material_requisition_lines"
    SET "approval" = 'APPROVED', "decidedById" = NEW."approvedById", "decidedAt" = NEW."approvedAt"
    WHERE "mrId" = NEW."id" AND "approval" = 'PENDING';
  ELSIF OLD."status" = 'PENDING' AND NEW."status" = 'REJECTED' THEN
    UPDATE "material_requisition_lines"
    SET "approval" = 'REJECTED', "decidedById" = NEW."approvedById", "decidedAt" = NEW."approvedAt", "refuseReason" = NEW."rejectionReason"
    WHERE "mrId" = NEW."id" AND "approval" = 'PENDING';
  END IF;
  RETURN NEW;
END
$$;

-- CreateTrigger
CREATE TRIGGER "mr_lines_follow_requisition"
AFTER UPDATE OF "status" ON "material_requisitions"
FOR EACH ROW EXECUTE FUNCTION "mr_lines_follow_requisition"();
