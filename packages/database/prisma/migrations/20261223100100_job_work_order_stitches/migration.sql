-- Embroidery priced per 1,000 stitches on the Production Floor (owner, 23 Dec 2026):
-- floor job work orders have no lines, so the stitches in one piece sit on the order
-- itself (a store order line's own count still wins). Additive only: one nullable
-- column. Safe to apply before the code that uses it.

ALTER TABLE "job_work_orders" ADD COLUMN "stitchesPerPiece" INTEGER;
