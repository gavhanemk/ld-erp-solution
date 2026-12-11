-- The recycle bin for sample requests (owner, 11 Dec 2026), as purchase orders
-- and enquiries have one.
--
-- Two nullable columns and an index. Additive: nothing renamed, nothing
-- dropped, no data rewritten. Every request already on the system has a NULL
-- deletedAt, which means "not deleted", so nothing changes for any of them.
--
-- Only a request never released (nothing bought, issued, made, sent or
-- charged) can be deleted. Deleting marks it here; every list and screen
-- outside the bin passes over it, and restoring clears the mark.

-- AlterTable
ALTER TABLE "sample_requests" ADD COLUMN     "deletedAt" TIMESTAMP(3);
ALTER TABLE "sample_requests" ADD COLUMN     "deletedById" TEXT;

-- CreateIndex
CREATE INDEX "sample_requests_deletedAt_idx" ON "sample_requests"("deletedAt");
