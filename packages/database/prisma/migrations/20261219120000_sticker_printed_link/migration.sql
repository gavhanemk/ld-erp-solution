-- Each package sticker remembers the sticker link address its last print
-- carried in the QR, so the sticker drawn on a screen is always the one on the
-- roll — even after a link address is set in Settings → Company (19 Dec 2026,
-- the owner: the stickers already on rolls must keep scanning as they are).
--
-- Every package sticker printed until now carried its bare code: the label page
-- never used the link address, and none was set on live. So every existing
-- package is recorded with "" (the bare code). Packages made from now on stay
-- empty until their first print records what it carried.

-- AlterTable
ALTER TABLE "stock_packages" ADD COLUMN "printedLinkAddress" TEXT;

-- Backfill: what every sticker already printed carries today.
UPDATE "stock_packages" SET "printedLinkAddress" = '';
