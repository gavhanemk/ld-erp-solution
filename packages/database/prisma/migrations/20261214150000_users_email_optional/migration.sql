-- Sticker tracking, Phase 3 (12 Dec 2026, docs/16 §5.2): a contractor's login
-- needs no email address. In a migration of its own, as approved. Additive: the
-- column only stops being required; every user keeps the address they have.

-- AlterTable
ALTER TABLE "users" ALTER COLUMN "email" DROP NOT NULL;
