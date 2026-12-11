-- Sticker tracking, Phase 1 (11 Dec 2026, docs/16 §2.2, §9). Additive only: a
-- new enum and a new table for the identity chain, and an empty company field
-- for the sticker link address. Nothing existing is changed. The table is
-- filled by tools/backfill-trace-links.ts, run separately.

-- AlterTable
ALTER TABLE "company" ADD COLUMN "stickerLinkAddress" TEXT;

-- CreateEnum
CREATE TYPE "TraceKind" AS ENUM ('DOCUMENT', 'PACKAGE', 'LAY', 'BUNDLE', 'WASH_LOT', 'GARMENT', 'CARTON');

-- CreateTable
CREATE TABLE "trace_links" (
    "id" TEXT NOT NULL,
    "parentKind" "TraceKind" NOT NULL,
    "parentCode" TEXT NOT NULL,
    "childKind" "TraceKind" NOT NULL,
    "childCode" TEXT NOT NULL,
    "qty" DECIMAL(12,3) NOT NULL,
    "uom" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "reversedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trace_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "trace_links_eventType_eventId_parentCode_childCode_key" ON "trace_links"("eventType", "eventId", "parentCode", "childCode");

-- CreateIndex
CREATE INDEX "trace_links_parentKind_parentCode_idx" ON "trace_links"("parentKind", "parentCode");

-- CreateIndex
CREATE INDEX "trace_links_childKind_childCode_idx" ON "trace_links"("childKind", "childCode");
