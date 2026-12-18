-- Job Work In rolls get a note, as purchase rolls already have (grn_rolls.note):
-- "short width", "checked at cutting", filled in or changed at any time from
-- Roll details, and printed on the roll's sticker. Additive only: one empty
-- column, nothing backfilled, nothing read from it until the new screens ask.

-- AlterTable
ALTER TABLE "customer_grn_rolls" ADD COLUMN "note" TEXT;
