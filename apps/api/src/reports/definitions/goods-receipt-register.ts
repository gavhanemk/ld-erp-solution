import { GRN_ORDER_SELECT } from '../../lib/grnOrders'
import type { Prisma } from '@prisma/client'
import type { Panel, ReportDefinition, Tone } from '../types'
import { ITEM_SHADE } from '../../lib/fabric'
import {
  byMonth,
  dateRangeFilters,
  dayRange,
  istDaysBetween,
  mean,
  round2,
  supplierFilter,
  searchFilter,
  itemAndVariants,
  itemFilter,
  shadeColumns,
  shadeOf,
  sumByItem,
  topWithRest,
  grnLineOfBrand,
  purchaseBrandFilter,
} from './shared'
import { qcByGrnLine } from '../../services/grnQc.service'

/** Refused is the one state on a receipt that needs somebody to act. */
const STATUS_TONE: Record<string, Tone> = {
  DRAFT: 'neutral',
  QC_PENDING: 'warn',
  ACCEPTED: 'good',
  REJECTED: 'bad',
  CANCELLED: 'neutral',
}

const STATUS_WORDS: Record<string, string> = {
  DRAFT: 'Draft',
  QC_PENDING: 'Waiting for checking',
  ACCEPTED: 'Received',
  REJECTED: 'Refused',
  CANCELLED: 'Cancelled',
}

/*
 * Whether the supplier's bill for a delivery has been booked — the same test
 * the Goods Receipt screen and the bill form use: what arrived against what
 * live bills have claimed. Cancelled bills claim nothing.
 */
const BILLING_WORDS: Record<string, string> = {
  NOT_BILLED: 'Not billed',
  PART_BILLED: 'Part billed',
  BILLED: 'Billed',
}

const BILLING_TONE: Record<string, Tone> = {
  NOT_BILLED: 'warn',
  PART_BILLED: 'info',
  BILLED: 'good',
}


/**
 * What actually arrived, one row per item on each receipt — and whether the
 * supplier's bill for it has been booked.
 *
 * Per line rather than per receipt, because a receipt's whole substance is
 * what turned up and how much of it went back, and because a receipt can be
 * part billed. This was two reports — this register and "GRN Against Bill" —
 * reading the same receipt lines; the billing columns and the Billing filter
 * are that second report, here.
 *
 * The value not billed is at the receipt's own rate, before tax: what the
 * goods are in stock at, and so what the books carry with no bill behind it.
 */
export const goodsReceiptRegister: ReportDefinition = {
  id: 'goods-receipt-register',
  module: 'purchase',
  title: 'Goods Receipt Register',
  description:
    'Every item booked in at the gate — ordered, received, refused and into stock — and how much of it the supplier has billed.',
  filters: [
    ...dateRangeFilters,
    supplierFilter,
    itemFilter,
    purchaseBrandFilter,
    {
      key: 'status',
      label: 'Status',
      type: 'select',
      // A receipt is saved Received and can be cancelled; nothing else is ever written to it.
      options: (['ACCEPTED', 'CANCELLED'] as const).map((value) => ({ value, label: STATUS_WORDS[value] })),
    },
    {
      key: 'billing',
      label: 'Billing',
      emptyLabel: 'Billed or not',
      type: 'select',
      options: Object.entries(BILLING_WORDS).map(([value, label]) => ({ value, label })),
    },
    searchFilter,
  ],
  columns: [
    { key: 'grnDate', label: 'GRN Date', type: 'date', width: 14 },
    { key: 'grnNumber', label: 'GRN No.', type: 'text', width: 16 },
    { key: 'poNumber', label: 'PO No.', type: 'text', width: 14 },
    { key: 'supplier', label: 'Supplier', type: 'text', width: 28 },
    { key: 'challanNo', label: 'Supplier Challan No.', type: 'text', width: 14 },
    { key: 'itemCode', label: 'Item Code', type: 'text', width: 16 },
    { key: 'item', label: 'Item', type: 'text', width: 30 },
    ...shadeColumns,
    { key: 'uom', label: 'UOM', type: 'text', width: 8 },
    // The PO line's quantity, repeated on every delivery against it: not added down (audit 14 Dec 2026).
    { key: 'ordered', label: 'Ordered', type: 'qty', total: 'none' },
    { key: 'received', label: 'Received', type: 'qty', total: 'sum' },
    { key: 'rejected', label: 'Rejected', type: 'qty', total: 'sum' },
    // From the quality check (optional), not the receipt: a receipt line's own rejected figure is always 0.
    { key: 'qcState', label: 'QC', type: 'text', width: 13 },
    { key: 'accepted', label: 'Into Stock', type: 'qty', total: 'sum' },
    { key: 'rate', label: 'Rate', type: 'money', total: 'none' },
    { key: 'receivedValue', label: 'Received Value', type: 'money', total: 'sum' },
    { key: 'rejectedValue', label: 'Rejected Value', type: 'money', total: 'sum' },
    { key: 'billedQty', label: 'Billed', type: 'qty', total: 'sum' },
    { key: 'unbilledQty', label: 'Not Billed', type: 'qty', total: 'sum' },
    { key: 'unbilledValue', label: 'Value Not Billed', type: 'money', total: 'sum' },
    { key: 'billNumbers', label: 'Purchase Bill No(s).', type: 'text', width: 18 },
    { key: 'theirBills', label: 'Supplier Bill No(s).', type: 'text', width: 20 },
    { key: 'store', label: 'Store', type: 'text', width: 22 },
    {
      key: 'status',
      label: 'Status',
      type: 'badge',
      badges: STATUS_WORDS,
      badgeTones: STATUS_TONE,
      width: 18,
    },
    {
      key: 'billing',
      label: 'Billing',
      type: 'badge',
      badges: BILLING_WORDS,
      badgeTones: BILLING_TONE,
      width: 13,
    },
    { key: 'daysUnbilled', label: 'Days Unbilled', type: 'integer', width: 13 },
  ],

  summary: {
    // By what was refused, not by what arrived: the biggest delivery is
    // rarely the one a manager needs to look at, and the worst one always is.
    title: 'Most refused at the gate',
    columns: ['grnDate', 'grnNumber', 'supplier', 'item', 'received', 'rejected', 'rejectedValue', 'status'],
    by: 'rejectedValue',
    limit: 12,
  },

  /**
   * By supplier, with the unit on a slicer.
   *
   * Receipts are the one register whose quantities genuinely cannot be added
   * down a column — metres and pieces sit in the same one. A slicer is the
   * fix rather than a caveat: pick a UOM and every total under it is in that
   * unit.
   */
  pivot: {
    rows: 'supplier',
    values: ['received', 'rejected', 'accepted'],
    slicers: ['status', 'store', 'uom'],
    note: 'Quantities in different units share these columns. Pick a UOM before reading a total.',
  },

  // Printed as a register, its lines grouped under each receipt: the date, GRN
  // number, order, supplier and challan print once, on the first line, as the
  // old ERP's registers did.
  register: {
    documentKey: 'grnNumber',
    noun: { one: 'GRN', many: 'GRNs' },
    documentColumns: ['grnDate', 'grnNumber', 'supplier', 'challanNo'],
    // Listed so the numbering has no gap, counted nowhere: its quantities are blank (audit 14 Dec 2026).
    void: { key: 'status', value: 'CANCELLED', word: 'cancelled' },
    // Every field in a column of its own (owner, 14 Dec 2026).
    separateColumns: true,
  },

  async run({ tx, params, rowCap }) {
    const range = dayRange(params)
    // A parent picked brings every one of its variants.
    const itemIds = await itemAndVariants(tx, params.itemId)
    const where: Prisma.GRNWhereInput = {
      ...(params.status ? { status: params.status as Prisma.EnumGRNStatusFilter['equals'] } : {}),
      // The receipt's own supplier, the same for one PO or several (Book GRN, 11 Dec 2026).
      ...(params.supplierId ? { supplierId: params.supplierId } : {}),
      ...(range ? { grnDate: range } : {}),
      // The same two clauses the Goods Receipt list runs, so the Export button
      // on that screen reports on exactly the rows it is showing.
      ...(itemIds || params.brandId
        ? { lines: { some: { ...(itemIds ? { itemId: { in: itemIds } } : {}), ...(params.brandId ? grnLineOfBrand(params.brandId) : {}) } } }
        : {}),
      ...(params.q
        ? {
            OR: [
              { grnNumber: { contains: params.q, mode: 'insensitive' as const } },
              { lines: { some: { poLine: { po: { poNumber: { contains: params.q, mode: 'insensitive' as const } } } } } },
              { supplier: { name: { contains: params.q, mode: 'insensitive' as const } } },
            ],
          }
        : {}),
    }

    // The cap counts receipts, since that is what is fetched; the rows it
    // produces are their lines, and the Notes sheet says which is which.
    const totalRows = await tx.gRN.count({ where })
    const receipts = await tx.gRN.findMany({
      where,
      take: rowCap,
      orderBy: [{ grnDate: 'asc' }, { grnNumber: 'asc' }],
      select: {
        grnNumber: true,
        grnDate: true,
        challanNo: true,
        status: true,
        po: { select: { ...GRN_ORDER_SELECT, brandId: true } },
        supplier: { select: { name: true } },
        lines: {
          select: {
            id: true,
            itemId: true,
            orderedQty: true,
            receivedQty: true,
            acceptedQty: true,
            unitRate: true,
            uomFactor: true,
            // With the PO it is on: a Book GRN receipt's lines are on several.
            poLine: { select: { unitRate: true, discount: true, uomFactor: true, po: { select: { ...GRN_ORDER_SELECT, brandId: true } } } },
            billLines: {
              where: { bill: { status: { not: 'CANCELLED' } } },
              select: {
                qty: true,
                bill: { select: { billNumber: true, supplierInvoiceNo: true } },
              },
            },
            item: { select: { code: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
            warehouse: { select: { name: true } },
          },
        },
      },
    })

    // What the checks not cancelled rejected on each line (audit 14 Dec 2026: Rejected read the receipt line's
    // own figure, pinned at 0 since QC moved to its own checks, so it was always nothing).
    const qc = await qcByGrnLine(tx, receipts.flatMap((g) => g.lines.map((l) => l.id)))

    const all = receipts.flatMap((g) =>
      // With an item picked, its lines only (audit 14 Dec 2026: the other lines of its receipts came too).
      // With an item or a brand picked, its lines only (a brand: the line's PO, or the receipt's for a line with none).
      g.lines
        .filter((l) => !itemIds || itemIds.includes(l.itemId))
        .filter((l) => !params.brandId || (l.poLine ? l.poLine.po?.brandId : g.po?.brandId) === params.brandId)
        .map((l) => {
        const received = Number(l.receivedQty)
        const cancelledReceipt = g.status === 'CANCELLED'
        const billedQty = round2(l.billLines.reduce((s, b) => s + Number(b.qty), 0))
        const unbilledQty = cancelledReceipt ? 0 : round2(Math.max(0, received - billedQty))
        // The receipt's own rate, falling back to the order line's net of its
        // discount for a receipt booked before receipts carried one.
        // Quantities here are in pieces; a line bought in a pack is priced per it, so its rate per piece.
        const receiptRate = Number(l.unitRate) / (Number(l.uomFactor) || 1)
        const rate =
          receiptRate > 0
            ? receiptRate
            : round2((Number(l.poLine?.unitRate ?? 0) / (Number(l.poLine?.uomFactor ?? 1) || 1)) * (1 - Number(l.poLine?.discount ?? 0) / 100))
        return {
          grnDate: g.grnDate,
          grnNumber: g.grnNumber,
          poNumber: l.poLine?.po?.poNumber ?? g.po?.poNumber ?? '',
          supplier: g.supplier?.name ?? '',
          challanNo: g.challanNo ?? '',
          itemCode: l.item.code,
          item: l.item.name,
          ...shadeOf(l.item),
          uom: l.item.uom?.symbol ?? '',
          ordered: Number(l.orderedQty),
          received,
          rejected: round2(qc.get(l.id)?.rejected ?? 0),
          qcState: cancelledReceipt
            ? ''
            : !qc.has(l.id)
              ? 'Not checked'
              : (qc.get(l.id)!.rejected ?? 0) <= 0
                ? 'Passed'
                : qc.get(l.id)!.rejected >= received - 0.0005
                  ? 'Rejected'
                  : 'Part rejected',
          accepted: Number(l.acceptedQty),
          billedQty,
          unbilledQty,
          unbilledValue: round2(unbilledQty * rate),
          rate: round2(rate),
          receivedValue: round2(received * rate),
          rejectedValue: round2((qc.get(l.id)?.rejected ?? 0) * rate),
          acceptedValue: round2(Number(l.acceptedQty) * rate),
          billNumbers: [...new Set(l.billLines.map((b) => b.bill.billNumber))].join(', '),
          theirBills: [...new Set(l.billLines.map((b) => b.bill.supplierInvoiceNo ?? ''))]
            .filter(Boolean)
            .join(', '),
          store: l.warehouse?.name ?? '',
          status: g.status,
          // A cancelled receipt has nothing to bill, so it carries no billing.
          billing: cancelledReceipt
            ? ''
            : billedQty <= 0
              ? 'NOT_BILLED'
              : billedQty < received
                ? 'PART_BILLED'
                : 'BILLED',
          // In India's days (the live API runs on UTC).
          daysUnbilled: unbilledQty > 0 ? Math.max(0, istDaysBetween(g.grnDate)) : 0,
        }
      })
    )
    const rows = params.billing ? all.filter((r) => r.billing === params.billing) : all

    // A cancelled receipt is listed and counted nowhere — it booked nothing in.
    const live = rows.filter((r) => r.status !== 'CANCELLED')
    const cancelled = rows.length - live.length
    const received = round2(live.reduce((s, r) => s + r.receivedValue, 0))
    const rejected = round2(live.reduce((s, r) => s + r.rejectedValue, 0))
    const accepted = round2(live.reduce((s, r) => s + r.acceptedValue, 0))
    const deliveries = new Set(live.map((r) => r.grnNumber)).size

    // By item code: one name in two designs is two items.
    const byItem = sumByItem(live, (r) => r.acceptedValue)

    const bySupplierRejects = new Map<string, number>()
    for (const r of live) {
      if (r.rejectedValue > 0)
        bySupplierRejects.set(r.supplier, (bySupplierRejects.get(r.supplier) ?? 0) + r.rejectedValue)
    }

    const rejectRate = received === 0 ? null : rejected / received

    // Goods in stock with no bill behind them yet, and the ones waiting long.
    const unbilled = live.filter((r) => r.unbilledQty > 0)
    const unbilledValue = round2(unbilled.reduce((s, r) => s + r.unbilledValue, 0))
    const staleUnbilled = unbilled.filter((r) => r.daysUnbilled > 30)
    const staleUnbilledValue = round2(staleUnbilled.reduce((s, r) => s + r.unbilledValue, 0))

    const bySupplier = new Map<string, number>()
    for (const r of live) bySupplier.set(r.supplier, (bySupplier.get(r.supplier) ?? 0) + r.acceptedValue)

    const byStore = new Map<string, number>()
    for (const r of live) {
      if (r.store) byStore.set(r.store, (byStore.get(r.store) ?? 0) + r.acceptedValue)
    }

    /*
     * The six biggest suppliers by what actually reached stock.
     *
     * Ranked on accepted rather than received, because a supplier who sends a
     * great deal and has most of it refused is not a big supplier — they are
     * a problem, and the split panel below is where that shows.
     */
    const topSuppliers = [...bySupplier.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([name]) => name)

    const supplierSum = (supplier: string, pick: (r: (typeof live)[number]) => number) =>
      round2(live.filter((r) => r.supplier === supplier).reduce((s, r) => s + pick(r), 0))

    const insights: string[] = []
    if (rejected > 0) {
      insights.push(
        `₹${rejected.toLocaleString('en-IN')} of the ₹${received.toLocaleString('en-IN')} received was rejected — ${((rejected / received) * 100).toFixed(1)}% by value.`
      )
      const worst = [...bySupplierRejects.entries()].sort((a, b) => b[1] - a[1])[0]
      if (worst)
        insights.push(
          `Most rejections came against ${worst[0]} — ₹${round2(worst[1]).toLocaleString('en-IN')}.`
        )
    } else if (live.length) {
      insights.push('Nothing was rejected in this period.')
    }
    if (unbilled.length) {
      insights.push(
        `₹${unbilledValue.toLocaleString('en-IN')} of goods received is still waiting for the supplier's bill, on ${new Set(unbilled.map((r) => r.grnNumber)).size} receipt${new Set(unbilled.map((r) => r.grnNumber)).size === 1 ? '' : 's'}.`
      )
    }
    if (deliveries) {
      insights.push(
        `${deliveries} ${deliveries === 1 ? 'delivery' : 'deliveries'} across ${new Set(live.map((r) => r.supplier)).size} suppliers, covering ${byItem.length} items.`
      )
    }

    const BLANK_WHEN_CANCELLED = ['ordered', 'received', 'rejected', 'accepted', 'receivedValue', 'rejectedValue', 'billedQty', 'unbilledQty', 'unbilledValue', 'daysUnbilled'] as const
    const printed = rows.map((r) => (r.status === 'CANCELLED' ? { ...r, ...Object.fromEntries(BLANK_WHEN_CANCELLED.map((k) => [k, null])) } : r))

    return {
      rows: printed,
      totalRows,
      analysis: {
        exceptions: [
          {
            label: 'Refused at the gate',
            value: rejected || null,
            format: 'money',
            basis: `of ₹${received.toLocaleString('en-IN')} received — raise a debit note if it has been billed`,
            tone: 'bad',
          },
          {
            label: 'Refusal rate',
            // Only when it is above the two percent the mill treats as
            // ordinary wastage. Below that it is a KPI, not an exception.
            value: rejectRate != null && rejectRate > 0.02 ? rejectRate : null,
            format: 'percent',
            basis: 'above the 2% treated as ordinary wastage',
            tone: 'bad',
          },
          {
            label: 'Not billed for over 30 days',
            value: staleUnbilledValue || null,
            format: 'money',
            basis: `${staleUnbilled.length} line${staleUnbilled.length === 1 ? '' : 's'} — ask the supplier for the bill`,
            tone: 'warn',
          },
          {
            label: 'Not yet checked',
            value: live.filter((r) => r.qcState === 'Not checked').length || null,
            format: 'integer',
            basis: 'receipt lines with no quality check (checking is optional)',
            tone: 'warn',
          },
        ],
        headline:
          live.length === 0
            ? 'Nothing was booked in during this period.'
            : `${deliveries} deliveries booked in, ₹${accepted.toLocaleString('en-IN')} reaching stock.`,
        kpis: [
          {
            label: 'Deliveries',
            value: live.length ? deliveries : null,
            format: 'integer',
            basis: `${live.length} item lines across them`,
          },
          {
            label: 'Received',
            value: live.length ? received : null,
            format: 'money',
            basis: 'value booked at the gate',
          },
          {
            label: 'Refused',
            value: live.length ? rejected : null,
            format: 'money',
            basis: `of ₹${received.toLocaleString('en-IN')} received`,
            tone: rejected > 0 ? 'warn' : 'good',
          },
          {
            label: 'Refusal rate',
            value: rejectRate,
            format: 'percent',
            basis:
              received > 0
                ? `₹${rejected.toLocaleString('en-IN')} of ₹${received.toLocaleString('en-IN')}`
                : 'nothing received to measure against',
            tone: rejectRate != null && rejectRate > 0.02 ? 'bad' : rejectRate ? 'warn' : 'good',
          },
        ],
        trend:
          byMonth(
            live,
            (r) => r.grnDate,
            (r) => r.acceptedValue
          ).length > 1
            ? {
                title: 'Units reaching stock, by month',
                valueLabel: 'Into stock',
                format: 'money',
                points: byMonth(
                  live,
                  (r) => r.grnDate,
                  (r) => r.acceptedValue
                ),
              }
            : undefined,
        panels: (
          [
            {
              title: 'Most received items',
              question: 'ranking',
              format: 'money',
              points: topWithRest(byItem, 8),
              note: 'Quantity that reached stock. Units differ by item — see the Data sheet.',
            },
            {
              title: 'Refusals by supplier',
              question: 'ranking',
              format: 'money',
              points: [...bySupplierRejects]
                .map(([label, value]) => ({ label, value: round2(value), exception: true }))
                .sort((a, b) => b.value - a.value)
                .slice(0, 6),
              note: 'Every bar here is an exception, so every bar is red.',
            },
            {
              /*
               * Quality, per supplier, in one bar each.
               *
               * The refusals ranking above says who was refused most in units,
               * which flatters a small supplier and punishes a large one. This
               * puts the refusal beside what the same supplier got right, so a
               * short red tip on a long bar reads differently from a short red
               * tip on a short one.
               */
              title: 'What each supplier delivered, and what was refused',
              question: 'split',
              format: 'money',
              points: topSuppliers.map((s) => ({ label: s, value: supplierSum(s, (r) => r.receivedValue) })),
              series: [
                {
                  name: 'Into stock',
                  values: topSuppliers.map((s) => supplierSum(s, (r) => r.acceptedValue)),
                  tone: 'good',
                },
                {
                  name: 'Refused',
                  values: topSuppliers.map((s) => supplierSum(s, (r) => r.rejectedValue)),
                  tone: 'bad',
                },
              ],
              note: 'The six biggest suppliers by what reached stock. Units differ by item.',
            },
            {
              title: 'Where the goods were put away',
              question: 'comparison',
              format: 'money',
              points: [...byStore]
                .map(([label, value]) => ({ label, value: round2(value) }))
                .sort((a, b) => b.value - a.value)
                .slice(0, 8),
              note: 'Quantity into each store. A receipt split across stores counts in each.',
            },
          ] as Panel[]
        ).filter((p) => p.points.length > 0),
        insights,
        caveats: [
          cancelled > 0
            ? `${cancelled} line${cancelled === 1 ? '' : 's'} on cancelled receipts appear on the Data sheet and are counted nowhere on this Dashboard.`
            : 'No cancelled receipts fell in this period.',
          'Quantities are in each item’s own unit and are totalled unit by unit. The dashboard’s figures are values — quantity × the receipt’s rate per piece — so receipts in different units add up.',
          'Rejected is what the quality checks not cancelled rejected; a line never checked reads "Not checked" (checking is optional).',
          'Billed counts live bills only. The value not billed is at the receipt rate, before tax.',
        ],
      },
    }
  },
}
