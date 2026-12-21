-- BOM lines: a colour's line on another colour's item, on purpose (21 Dec
-- 2026): a contrast, such as a white collar on a navy shirt. A fabric of
-- another colour on a colour's line is otherwise refused as a slip, so that
-- colour is never planned or cut from the wrong fabric.
--
-- Additive only. Every existing line gets false, and every existing line is
-- common (no colours of its own), which the rule does not look at.

-- AlterTable
ALTER TABLE "bom_lines" ADD COLUMN "contrast" BOOLEAN NOT NULL DEFAULT false;
