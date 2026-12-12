-- Job Work Out Phase 4 (docs/15 §15): settle, charges, bills, value.
-- Charges (what we owe a job worker, R30), how much of each a bill billed
-- (R39), debit-note proposals (R37), bills above the charge rate waiting for
-- approval, and the lost quantity on a receipt line with its reason (D2).
-- Adds only; nothing is dropped or rewritten.

-- CreateEnum
CREATE TYPE "JobWorkChargeSource" AS ENUM ('INSPECTION', 'RECEIPT', 'LUMP_SUM');

-- CreateEnum
CREATE TYPE "JobWorkProposalKind" AS ENUM ('DAMAGED', 'REJECTED', 'LOST', 'EXCESS_LOSS');

-- CreateEnum
CREATE TYPE "JobWorkProposalStatus" AS ENUM ('OPEN', 'RAISED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "JobWorkBillRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "PurchaseNoteReason" ADD VALUE 'LOST_AT_JOB_WORKER';
ALTER TYPE "PurchaseNoteReason" ADD VALUE 'EXCESS_PROCESS_LOSS';
ALTER TYPE "PurchaseNoteReason" ADD VALUE 'REJECTED_WORKMANSHIP';

-- AlterTable
ALTER TABLE "job_work_return_lines" ADD COLUMN     "lostPaidBy" "LossPaidBy",
ADD COLUMN     "lostQty" DECIMAL(10,3) NOT NULL DEFAULT 0,
ADD COLUMN     "lostReasonId" TEXT;

-- CreateTable
CREATE TABLE "job_work_charges" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderLineId" TEXT,
    "jobWorkerId" TEXT NOT NULL,
    "source" "JobWorkChargeSource" NOT NULL,
    "returnLineId" TEXT,
    "inspectionLineId" TEXT,
    "chargeDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "pieces" DECIMAL(12,3) NOT NULL,
    "qty" DECIMAL(12,3) NOT NULL,
    "basis" "RateBasis" NOT NULL,
    "rate" DECIMAL(10,2),
    "amount" DECIMAL(12,2),
    "warehouseId" TEXT,
    "grade" TEXT,
    "valueAdded" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "waived" BOOLEAN NOT NULL DEFAULT false,
    "waivedById" TEXT,
    "waivedAt" TIMESTAMP(3),
    "waiveReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "job_work_charges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_work_charge_billings" (
    "id" TEXT NOT NULL,
    "chargeId" TEXT NOT NULL,
    "purchaseInvoiceId" TEXT NOT NULL,
    "qty" DECIMAL(12,3) NOT NULL,
    "rate" DECIMAL(10,2) NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "job_work_charge_billings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_work_proposals" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderLineId" TEXT,
    "jobWorkerId" TEXT NOT NULL,
    "kind" "JobWorkProposalKind" NOT NULL,
    "qty" DECIMAL(12,3) NOT NULL,
    "valuePerUnit" DECIMAL(14,4) NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "returnLineId" TEXT,
    "inspectionLineId" TEXT,
    "reasonId" TEXT,
    "warehouseId" TEXT,
    "grade" TEXT,
    "status" "JobWorkProposalStatus" NOT NULL DEFAULT 'OPEN',
    "noteId" TEXT,
    "dismissReason" TEXT,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "job_work_proposals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_work_bill_requests" (
    "id" TEXT NOT NULL,
    "jobWorkerId" TEXT NOT NULL,
    "supplierInvoiceNo" TEXT NOT NULL,
    "invoiceDate" TIMESTAMP(3) NOT NULL,
    "payload" JSONB NOT NULL,
    "total" DECIMAL(12,2) NOT NULL,
    "status" "JobWorkBillRequestStatus" NOT NULL DEFAULT 'PENDING',
    "requestedById" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decideNote" TEXT,
    "purchaseInvoiceId" TEXT,

    CONSTRAINT "job_work_bill_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "job_work_charges_jobWorkerId_waived_idx" ON "job_work_charges"("jobWorkerId", "waived");

-- CreateIndex
CREATE INDEX "job_work_charges_orderId_idx" ON "job_work_charges"("orderId");

-- CreateIndex
CREATE INDEX "job_work_charges_returnLineId_idx" ON "job_work_charges"("returnLineId");

-- CreateIndex
CREATE INDEX "job_work_charges_inspectionLineId_idx" ON "job_work_charges"("inspectionLineId");

-- CreateIndex
CREATE INDEX "job_work_charge_billings_chargeId_idx" ON "job_work_charge_billings"("chargeId");

-- CreateIndex
CREATE INDEX "job_work_charge_billings_purchaseInvoiceId_idx" ON "job_work_charge_billings"("purchaseInvoiceId");

-- CreateIndex
CREATE INDEX "job_work_proposals_orderId_status_idx" ON "job_work_proposals"("orderId", "status");

-- CreateIndex
CREATE INDEX "job_work_proposals_jobWorkerId_status_idx" ON "job_work_proposals"("jobWorkerId", "status");

-- CreateIndex
CREATE INDEX "job_work_proposals_returnLineId_idx" ON "job_work_proposals"("returnLineId");

-- CreateIndex
CREATE INDEX "job_work_proposals_inspectionLineId_idx" ON "job_work_proposals"("inspectionLineId");

-- CreateIndex
CREATE UNIQUE INDEX "job_work_bill_requests_purchaseInvoiceId_key" ON "job_work_bill_requests"("purchaseInvoiceId");

-- CreateIndex
CREATE INDEX "job_work_bill_requests_jobWorkerId_status_idx" ON "job_work_bill_requests"("jobWorkerId", "status");

-- AddForeignKey
ALTER TABLE "job_work_charges" ADD CONSTRAINT "job_work_charges_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "job_work_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_charges" ADD CONSTRAINT "job_work_charges_orderLineId_fkey" FOREIGN KEY ("orderLineId") REFERENCES "job_work_order_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_charges" ADD CONSTRAINT "job_work_charges_jobWorkerId_fkey" FOREIGN KEY ("jobWorkerId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_charges" ADD CONSTRAINT "job_work_charges_returnLineId_fkey" FOREIGN KEY ("returnLineId") REFERENCES "job_work_return_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_charges" ADD CONSTRAINT "job_work_charges_inspectionLineId_fkey" FOREIGN KEY ("inspectionLineId") REFERENCES "job_work_inspection_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_charges" ADD CONSTRAINT "job_work_charges_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_charges" ADD CONSTRAINT "job_work_charges_waivedById_fkey" FOREIGN KEY ("waivedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_charge_billings" ADD CONSTRAINT "job_work_charge_billings_chargeId_fkey" FOREIGN KEY ("chargeId") REFERENCES "job_work_charges"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_charge_billings" ADD CONSTRAINT "job_work_charge_billings_purchaseInvoiceId_fkey" FOREIGN KEY ("purchaseInvoiceId") REFERENCES "purchase_invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_proposals" ADD CONSTRAINT "job_work_proposals_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "job_work_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_proposals" ADD CONSTRAINT "job_work_proposals_orderLineId_fkey" FOREIGN KEY ("orderLineId") REFERENCES "job_work_order_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_proposals" ADD CONSTRAINT "job_work_proposals_jobWorkerId_fkey" FOREIGN KEY ("jobWorkerId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_proposals" ADD CONSTRAINT "job_work_proposals_returnLineId_fkey" FOREIGN KEY ("returnLineId") REFERENCES "job_work_return_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_proposals" ADD CONSTRAINT "job_work_proposals_inspectionLineId_fkey" FOREIGN KEY ("inspectionLineId") REFERENCES "job_work_inspection_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_proposals" ADD CONSTRAINT "job_work_proposals_reasonId_fkey" FOREIGN KEY ("reasonId") REFERENCES "loss_reasons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_proposals" ADD CONSTRAINT "job_work_proposals_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_proposals" ADD CONSTRAINT "job_work_proposals_noteId_fkey" FOREIGN KEY ("noteId") REFERENCES "purchase_notes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_proposals" ADD CONSTRAINT "job_work_proposals_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_bill_requests" ADD CONSTRAINT "job_work_bill_requests_jobWorkerId_fkey" FOREIGN KEY ("jobWorkerId") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_bill_requests" ADD CONSTRAINT "job_work_bill_requests_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_bill_requests" ADD CONSTRAINT "job_work_bill_requests_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_bill_requests" ADD CONSTRAINT "job_work_bill_requests_purchaseInvoiceId_fkey" FOREIGN KEY ("purchaseInvoiceId") REFERENCES "purchase_invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_work_return_lines" ADD CONSTRAINT "job_work_return_lines_lostReasonId_fkey" FOREIGN KEY ("lostReasonId") REFERENCES "loss_reasons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

