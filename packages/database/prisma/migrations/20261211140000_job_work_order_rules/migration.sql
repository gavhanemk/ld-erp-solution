-- Job Work Out, Phase 1: rules on job_work_orders the database itself keeps
-- (docs/15 §8.1, follow-up of 11 Dec 2026). A new migration: the two before it
-- are applied and never edited.
--
-- A floor order is one step of one MO: it has both. A store order names its
-- process. Every existing row already obeys both (floor orders are made with
-- their MO and step; store orders by the order service, which requires the
-- process), so adding them changes no row.
ALTER TABLE "job_work_orders"
  ADD CONSTRAINT "job_work_orders_floor_has_mo_and_step"
  CHECK ("source" <> 'FLOOR' OR ("moId" IS NOT NULL AND "stepId" IS NOT NULL));

ALTER TABLE "job_work_orders"
  ADD CONSTRAINT "job_work_orders_store_has_process"
  CHECK ("source" <> 'STORE' OR "operationId" IS NOT NULL);

-- A rate set by hand (an approved change) is kept when a draft is edited; a
-- looked-up one is looked up again when what it was looked up by changes.
ALTER TABLE "job_work_orders" ADD COLUMN "rateByHand" BOOLEAN NOT NULL DEFAULT false;
UPDATE "job_work_orders" SET "rateByHand" = true WHERE "rateSource" LIKE 'Changed by %';
