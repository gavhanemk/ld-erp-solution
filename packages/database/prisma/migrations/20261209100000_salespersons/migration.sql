-- The Salespersons master (9 Dec 2026): who takes an order, picked on a sales
-- quotation and order and added from there. Additive: a new table only; the
-- documents keep the salesperson's name as text, as before.

-- CreateTable
CREATE TABLE IF NOT EXISTS "salespersons" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "notes" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "salespersons_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "salespersons_code_key" ON "salespersons"("code");
CREATE INDEX IF NOT EXISTS "salespersons_name_idx" ON "salespersons"("name");
