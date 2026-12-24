-- How each bundle was added to a floor window, kept on the event saved from it (the owner, 24 Dec 2026: "save
-- how each bundle was added: Scanned, Picked by hand, or Typed, and show it in the bundle's history"). By bundle
-- id. Adds only: one nullable column. Safe to apply before the code that uses it.

-- AlterTable
ALTER TABLE "wip_events" ADD COLUMN     "addedHow" JSONB;
