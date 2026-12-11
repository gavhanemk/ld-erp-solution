-- A manufacturing order says itself whether it is job work (made from the
-- customer's own material), so a direct MO for a customer can be one too.
-- Every MO raised from a job-work sales order takes the flag from it, so
-- nothing changes for the orders already there.
ALTER TABLE "manufacturing_orders" ADD COLUMN "isJobWork" BOOLEAN NOT NULL DEFAULT false;

UPDATE "manufacturing_orders" m
SET "isJobWork" = true
FROM "sales_orders" s
WHERE m."soId" = s.id AND s."isJobWork" = true;
