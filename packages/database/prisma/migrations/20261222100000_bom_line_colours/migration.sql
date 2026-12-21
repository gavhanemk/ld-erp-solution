-- BOM lines: the style colours each line is for (21 Dec 2026, the owner: one
-- style BOM with common materials and colour-wise ones — the fabric of each
-- colour its own variant, the trims shared).
--
-- Additive only. Every existing line gets the default, an empty list, which
-- means "every colour of its BOM": exactly what each line meant before. No
-- existing row changes meaning, so approved BOMs, their history and running
-- manufacturing orders read as they did.

-- AlterTable
ALTER TABLE "bom_lines" ADD COLUMN "colors" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
