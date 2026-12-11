-- Sticker tracking, Phase 2 (11 Dec 2026, docs/16 §2): the enum values, in a
-- migration of their own — Postgres refuses a value used in the same transaction
-- that adds it, and nothing uses these until the next migration and the code.
-- Additive only.

-- CreateEnum
CREATE TYPE "HolderKind" AS ENUM ('STORE', 'DEPARTMENT', 'CONTRACTOR', 'VENDOR');

-- CreateEnum
CREATE TYPE "HandoverStatus" AS ENUM ('IN_TRANSIT', 'COUNTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "LossPaidBy" AS ENUM ('SUPPLIER', 'CONTRACTOR', 'VENDOR', 'US');

-- CreateEnum
CREATE TYPE "LossAppliesTo" AS ENUM ('FABRIC', 'PIECES', 'BOTH');

-- AlterEnum
ALTER TYPE "PackageMoveType" ADD VALUE 'HANDED_OVER';
ALTER TYPE "PackageMoveType" ADD VALUE 'COUNTED_IN';
ALTER TYPE "PackageMoveType" ADD VALUE 'CONSUMED';
ALTER TYPE "PackageMoveType" ADD VALUE 'LOSS';
ALTER TYPE "PackageMoveType" ADD VALUE 'RETURNED';

-- AlterEnum
ALTER TYPE "PackageStatus" ADD VALUE 'ON_FLOOR';
