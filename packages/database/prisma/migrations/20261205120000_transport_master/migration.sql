-- The Transport master (5 Dec 2026): who brings goods in, picked on Job Work
-- In's "Transport" and added from there. A receipt links to it and keeps the
-- name in "transporter" as before; old receipts keep only their typed name.

-- CreateTable
CREATE TABLE IF NOT EXISTS "transporters" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "gstin" TEXT,
    "contactPerson" TEXT,
    "phone" TEXT,
    "notes" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transporters_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "transporters_code_key" ON "transporters"("code");
CREATE INDEX IF NOT EXISTS "transporters_name_idx" ON "transporters"("name");

-- AlterTable
ALTER TABLE "customer_grn" ADD COLUMN IF NOT EXISTS "transporterId" TEXT;

-- AddForeignKey
ALTER TABLE "customer_grn" ADD CONSTRAINT "customer_grn_transporterId_fkey" FOREIGN KEY ("transporterId") REFERENCES "transporters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
