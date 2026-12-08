-- A purchase order line's note (8 Dec 2026). A fabric bought in colours is one
-- line on the order, saved as one row per colour; its note is printed under
-- the fabric name. The same note is kept on every colour row of the line, so
-- removing a colour cannot lose it. A plain item's row leaves it empty.
-- Only adds a column: nothing existing changes.
ALTER TABLE "purchase_order_lines" ADD COLUMN "lineNote" TEXT;
