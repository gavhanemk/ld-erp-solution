import type { Prisma } from '@prisma/client'

/**
 * The tables a document can be locked in, by name. Fixed, so nothing a caller
 * sends ever becomes part of the query.
 */
const TABLES = {
  grn: 'grn',
  stockTransfer: 'stock_transfers',
  customerGrn: 'customer_grn',
  customerReturn: 'customer_material_returns',
  purchaseReturn: 'purchase_returns',
  purchaseNote: 'purchase_notes',
  creditNote: 'credit_notes',
  fgReceipt: 'finished_goods_receipts',
  deliveryChallan: 'delivery_challans',
  jobWorkChallan: 'job_work_challans',
  stockAdjustment: 'stock_adjustments',
  requisition: 'material_requisitions',
  inwardQc: 'inward_qc',
  purchaseBill: 'purchase_invoices',
  jobWorkReturn: 'job_work_returns',
  jobWorkReturnLine: 'job_work_return_lines',
  jobWorkScrap: 'job_work_scrap',
  floorReturn: 'floor_returns',
  jobWorkOrder: 'job_work_orders',
  jobWorkInspection: 'job_work_inspections',
  purchaseOrder: 'purchase_orders',
  supplier: 'suppliers',
  jobWorkProposal: 'job_work_proposals',
  jobWorkCharge: 'job_work_charges',
  jobWorkBillRequest: 'job_work_bill_requests',
  supplierPayment: 'supplier_payments',
  manufacturingOrder: 'manufacturing_orders',
} as const

/**
 * Holds one document for the rest of the transaction before anything reads
 * its status. Two clicks at once — a double-click, two tabs — used to both
 * read "not cancelled yet" and both post the reversal; now the second waits
 * here and then reads what the first did. Read the document after this, never
 * before.
 */
export async function lockRow(tx: Prisma.TransactionClient, table: keyof typeof TABLES, id: string) {
  await tx.$queryRawUnsafe(`SELECT id FROM ld_erp."${TABLES[table]}" WHERE id = $1 FOR UPDATE`, id)
}

/**
 * The same hold, for a row other documents point at by foreign key — a
 * supplier, a purchase order (Book GRN and bills, 12 Dec 2026). Saves that
 * lock it still wait for each other, but a document being written that only
 * references it (its FOR KEY SHARE check) does not wait: with FOR UPDATE a
 * bill holding a PO and a receipt holding the supplier deadlocked.
 */
export async function lockRowNoKey(tx: Prisma.TransactionClient, table: 'supplier' | 'purchaseOrder' | 'manufacturingOrder', id: string) {
  await tx.$queryRawUnsafe(`SELECT id FROM ld_erp."${TABLES[table]}" WHERE id = $1 FOR NO KEY UPDATE`, id)
}
