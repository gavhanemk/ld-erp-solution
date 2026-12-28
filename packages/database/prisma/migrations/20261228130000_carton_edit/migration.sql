-- Cartons edited, split, merged and re-packed (28 Dec 2026, the owner: cartons stay flexible until the
-- invoice). Their history gets four new kinds. Additive only: no table or row changes.

-- AlterEnum
ALTER TYPE "FgCartonMoveKind" ADD VALUE 'PUT_IN';
ALTER TYPE "FgCartonMoveKind" ADD VALUE 'SPLIT';
ALTER TYPE "FgCartonMoveKind" ADD VALUE 'MERGE';
ALTER TYPE "FgCartonMoveKind" ADD VALUE 'REPACK';
