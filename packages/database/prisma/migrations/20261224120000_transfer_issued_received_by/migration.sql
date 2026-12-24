-- Who handed floor pieces over and who counted them in, picked from Masters → Employees (the owner,
-- 24 Dec 2026: "make Issued by a dropdown from a master list"). The names typed before stay in issuedBy
-- and receivedBy; the logged-in user stays in createdById. Adds only: two nullable columns, their
-- indexes and foreign keys. Safe to apply before the code that uses it.

-- AlterTable
ALTER TABLE "process_transfers" ADD COLUMN     "issuedById" TEXT,
ADD COLUMN     "receivedById" TEXT;

-- CreateIndex
CREATE INDEX "process_transfers_issuedById_idx" ON "process_transfers"("issuedById");

-- CreateIndex
CREATE INDEX "process_transfers_receivedById_idx" ON "process_transfers"("receivedById");

-- AddForeignKey
ALTER TABLE "process_transfers" ADD CONSTRAINT "process_transfers_issuedById_fkey" FOREIGN KEY ("issuedById") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "process_transfers" ADD CONSTRAINT "process_transfers_receivedById_fkey" FOREIGN KEY ("receivedById") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;
