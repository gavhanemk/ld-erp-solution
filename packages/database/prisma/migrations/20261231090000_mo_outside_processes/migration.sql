-- Some processes outside, chosen on the MO form (31 Dec 2026, the owner; job work design Part 2): the processes an
-- order sends out, each with its job worker and rate. A new empty table: saved orders read as before (the BOM's
-- rows). Safe to apply before the code.

-- CreateTable
CREATE TABLE "mo_outside_processes" (
    "id" TEXT NOT NULL,
    "moId" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "jobWorkerId" TEXT,
    "rate" DECIMAL(10,2),
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "mo_outside_processes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mo_outside_processes_jobWorkerId_idx" ON "mo_outside_processes"("jobWorkerId");

-- CreateIndex
CREATE UNIQUE INDEX "mo_outside_processes_moId_operationId_key" ON "mo_outside_processes"("moId", "operationId");

-- AddForeignKey
ALTER TABLE "mo_outside_processes" ADD CONSTRAINT "mo_outside_processes_moId_fkey" FOREIGN KEY ("moId") REFERENCES "manufacturing_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mo_outside_processes" ADD CONSTRAINT "mo_outside_processes_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "operations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mo_outside_processes" ADD CONSTRAINT "mo_outside_processes_jobWorkerId_fkey" FOREIGN KEY ("jobWorkerId") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
