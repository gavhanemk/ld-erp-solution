-- Job Work Out Phase 5 (docs/15 §5.2): a new job work order starts as a draft.
-- Phase 5's code sets the status itself on every new order, floor and store,
-- so this only changes what a row written without one gets. The old floor
-- code wrote none and looked for OPEN: no floor send to an outside unit
-- between this migration and the Phase 5 deploy (docs/15 §16.6).

-- AlterTable
ALTER TABLE "job_work_orders" ALTER COLUMN "status" SET DEFAULT 'DRAFT';
