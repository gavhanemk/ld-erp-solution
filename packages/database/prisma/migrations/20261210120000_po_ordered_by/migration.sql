-- Who in the mill asked for the goods on a purchase order (10 Dec 2026).
-- Optional free text; it fills the goods receipt's own "Ordered by". Additive: existing orders keep NULL.
ALTER TABLE "purchase_orders" ADD COLUMN "orderedBy" TEXT;
