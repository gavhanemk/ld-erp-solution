-- The phone's issue list kept in detail once issued (29 Dec 2026, the owner: "we should have track of this sticker (one
-- sticker for all) also in detail"): who issued it and what each sticker did. Adds only: two empty columns.

-- AlterTable
ALTER TABLE "issue_pick_lists" ADD COLUMN "issuedById" TEXT,
ADD COLUMN "result" JSONB;
