import type { ReportDefinition } from '../types'

/*
 * Job Work Out Phase 4 (docs/15 §15): two registers for the accounts desk.
 *
 * - Bill rates (S6): every job worker's bill line against the order's rate —
 *   above it (approved), below it (a deduction, with its reason), or at it.
 * - Lost at job workers (R36, Q8): goods sent and written off as lost, with
 *   their value and who pays — "ITC to review" for the CA, since credit on
 *   goods lost or written off may have to be reversed (section 17(5)(h)).
 */

const r2 = (n: number) => Math.round(n * 100) / 100
const r3 = (n: number) => Math.round(n * 1000) / 1000
const BASIS_UNIT: Record<string, string> = { PER_PIECE: 'pcs', PER_DOZEN: 'dozen', PER_METRE: 'm', PER_KG: 'kg', PER_1000_STITCHES: 'thousand stitches', LUMP_SUM: 'lump sum' }

export const jobWorkBillRates: ReportDefinition = {
  id: 'job-work-bill-rates',
  module: 'inventory',
  title: 'Job Work Bill Rates',
  description: "Each job worker's bill line against the order's rate: billed above it (approved by someone else), below it (a deduction, with why), or at it.",
  filters: [],
  columns: [
    { key: 'billDate', label: 'Bill Date', type: 'date', width: 12 },
    { key: 'billNumber', label: 'Our Bill No.', type: 'text', width: 16 },
    { key: 'theirBill', label: 'Their Bill No.', type: 'text', width: 16 },
    { key: 'jobWorker', label: 'Job Worker', type: 'text', width: 24 },
    { key: 'order', label: 'Order', type: 'text', width: 16 },
    { key: 'process', label: 'Process', type: 'text', width: 16 },
    { key: 'qty', label: 'Quantity Billed', type: 'qty', total: 'none' },
    { key: 'unit', label: 'Unit', type: 'text', width: 8 },
    { key: 'orderRate', label: 'Order Rate', type: 'money', total: 'none' },
    { key: 'billRate', label: 'Bill Rate', type: 'money', total: 'none' },
    { key: 'difference', label: 'Difference (₹)', type: 'money' },
    { key: 'kind', label: 'Rate', type: 'badge', width: 12 },
    { key: 'reason', label: 'Why', type: 'text', width: 30 },
  ],
  async run({ tx, rowCap }) {
    const rows = await tx.jobWorkChargeBilling.findMany({
      where: { purchaseInvoice: { status: { not: 'CANCELLED' } } },
      orderBy: { createdAt: 'desc' },
      take: rowCap + 1,
      select: {
        qty: true,
        rate: true,
        reason: true,
        purchaseInvoice: { select: { billNumber: true, supplierInvoiceNo: true, billDate: true } },
        charge: { select: { rate: true, basis: true, jobWorker: { select: { name: true } }, order: { select: { orderNumber: true, operation: { select: { name: true } } } } } },
      },
    })
    const shown = rows.slice(0, rowCap)
    return {
      rows: shown.map((b) => {
        const orderRate = Number(b.charge.rate ?? 0)
        const billRate = Number(b.rate)
        const diff = r2(Number(b.qty) * (billRate - orderRate))
        return {
          billDate: b.purchaseInvoice.billDate,
          billNumber: b.purchaseInvoice.billNumber,
          theirBill: b.purchaseInvoice.supplierInvoiceNo,
          jobWorker: b.charge.jobWorker.name,
          order: b.charge.order.orderNumber,
          process: b.charge.order.operation?.name ?? '',
          qty: r3(Number(b.qty)),
          unit: BASIS_UNIT[b.charge.basis] ?? '',
          orderRate,
          billRate,
          difference: diff,
          kind: billRate > orderRate ? 'Above' : billRate < orderRate ? 'Deduction' : 'At rate',
          reason: b.reason ?? '',
        }
      }),
      ...(rows.length > rowCap ? { totalRows: rows.length } : {}),
    }
  },
}

export const jobWorkLost: ReportDefinition = {
  id: 'job-work-lost',
  module: 'inventory',
  title: 'Lost at Job Workers (ITC to Review)',
  description:
    'Goods sent for job work and written off as lost (closed by hand), with their value and who pays. For the CA: input tax credit on goods lost or written off may have to be reversed (section 17(5)(h)).',
  filters: [],
  columns: [
    { key: 'date', label: 'Written Off', type: 'date', width: 12 },
    { key: 'receipt', label: 'Receipt', type: 'text', width: 16 },
    { key: 'challan', label: 'Challan', type: 'text', width: 16 },
    { key: 'challanDate', label: 'Sent On', type: 'date', width: 12 },
    { key: 'jobWorker', label: 'Job Worker', type: 'text', width: 24 },
    { key: 'item', label: 'Item', type: 'text', width: 30 },
    { key: 'qty', label: 'Quantity Lost', type: 'qty', total: 'none' },
    { key: 'unit', label: 'Unit', type: 'text', width: 8 },
    { key: 'value', label: 'Value (₹)', type: 'money' },
    { key: 'reason', label: 'Loss Reason', type: 'text', width: 26 },
    { key: 'paidBy', label: 'Who Pays', type: 'badge', width: 12 },
  ],
  async run({ tx, rowCap }) {
    const lines = await tx.jobWorkReturnLine.findMany({
      where: { lostQty: { gt: 0 }, challanLine: { ownership: 'OWNED' }, jobWorkReturn: { cancelledAt: null } },
      orderBy: { jobWorkReturn: { returnDate: 'desc' } },
      take: rowCap + 1,
      select: {
        id: true,
        lostQty: true,
        lostPaidBy: true,
        lostReason: { select: { name: true } },
        challanLine: { select: { item: { select: { name: true, uom: { select: { symbol: true } } } } } },
        jobWorkReturn: { select: { id: true, returnNumber: true, returnDate: true, challan: { select: { challanNumber: true, challanDate: true, jobWorker: { select: { name: true } } } } } },
      },
    })
    const shown = lines.slice(0, rowCap)
    // What each write-off took out of stock, from the ledger rows of its receipt.
    const values = shown.length
      ? await tx.$queryRaw<Array<{ id: string; v: number }>>`
          SELECT "referenceId" AS id, COALESCE(SUM("outQty" * COALESCE("unitRate", 0)), 0)::float8 AS v
          FROM ld_erp.stock_ledger
          WHERE "referenceType" = 'JOB_WORK_RETURN' AND "outQty" > 0 AND "referenceId" = ANY(${shown.map((l) => l.jobWorkReturn.id)})
          GROUP BY "referenceId"`
      : []
    const valueOf = new Map(values.map((v) => [v.id, Number(v.v)]))
    const PAID: Record<string, string> = { VENDOR: 'Job worker', US: 'Us', SUPPLIER: 'Supplier', CONTRACTOR: 'Contractor' }
    return {
      rows: shown.map((l) => ({
        date: l.jobWorkReturn.returnDate,
        receipt: l.jobWorkReturn.returnNumber,
        challan: l.jobWorkReturn.challan.challanNumber,
        challanDate: l.jobWorkReturn.challan.challanDate,
        jobWorker: l.jobWorkReturn.challan.jobWorker.name,
        item: l.challanLine.item.name,
        qty: r3(Number(l.lostQty)),
        unit: l.challanLine.item.uom?.symbol ?? '',
        value: r2(valueOf.get(l.jobWorkReturn.id) ?? 0),
        reason: l.lostReason?.name ?? '',
        paidBy: l.lostPaidBy ? PAID[l.lostPaidBy] : '',
      })),
      ...(lines.length > rowCap ? { totalRows: lines.length } : {}),
    }
  },
}
