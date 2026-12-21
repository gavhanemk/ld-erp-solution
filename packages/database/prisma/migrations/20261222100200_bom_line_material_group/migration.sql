-- BOM lines: which material on the BOM form a line belongs to (21 Dec 2026,
-- the owner's style BOM). A colour-wise material is several lines, one for
-- each colour or group of colours; they share this so the form shows them as
-- one material with its colour lines under it.
--
-- Additive only, and nullable. Every existing line stays null, which the form
-- reads as a line on its own, exactly as it shows today. Nothing outside the
-- BOM form reads it: costs, plans, requisitions and MOs are unchanged.

-- AlterTable
ALTER TABLE "bom_lines" ADD COLUMN "materialGroup" TEXT;
