import type { Prisma } from '@prisma/client'
import type { Panel, ReportAnalysis, ReportDefinition, Tone } from '../types'
import { ITEM_SHADE } from '../../lib/fabric'
import { EXPENSE_BILL, GOODS_BILL } from '../../lib/billKind'
import { fromGstin, stateName } from '../../lib/gstStates'
import { oneOrMany } from './note-shared'
import {
  byMonth,
  dateRangeFilters,
  dayRange,
  mean,
  round2,
  supplierFilter,
  searchFilter,
  itemAndVariants,
  itemFilter,
  shadeColumns,
  shadeOf,
  topWithRest,
  billOfBrand,
  purchaseBrandFilter,
} from './shared'

/** Settled is green, part paid is the ordinary case, unpaid is waiting. */
const STATUS_TONE: Record<string, Tone> = {
  UNPAID: 'warn',
  PARTIAL: 'info',
  PAID: 'good',
  CANCELLED: 'neutral',
}

const STATUS_WORDS: Record<string, string> = {
  UNPAID: 'Unpaid',
  PARTIAL: 'Part paid',
  PAID: 'Paid',
  CANCELLED: 'Cancelled',
}

const money = (n: number) =>
  n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** "+500.00" or "−1,200.00": an add or a less, signed the way a register prints it. */
const signed = (n: number) => `${n < 0 ? '−' : '+'}${money(Math.abs(n))}`

/**
 * Every supplier bill booked in a period, line by line — the mill's Purchase
 * Detail Register.
 *
 * Laid out as the old ERP printed it. A bill's lines each carry their item,
 * quantity, rate and gross; the bill's own figures — what was added or taken
 * off, the taxable value, the tax split, the total, what has been paid and
 * what is still owed — print once, on its first line. So a bill of four
 * qualities is counted once in every total, and the gross of its lines plus
 * its add/less comes to its taxable value.
 *
 * The tax split is kept on the bill rather than rolled into one figure: input
 * credit is claimed CGST/SGST or IGST, never "GST", and this is the report the
 * accounts team reconciles GSTR-2B against.
 */
export const purchaseRegister: ReportDefinition = {
  id: 'purchase-register',
  module: 'purchase',
  title: 'Purchase Register',
  description:
    'Every supplier bill booked in the period, line by line, with its tax split, what has been paid and what is still owed.',
  filters: [
    ...dateRangeFilters,
    supplierFilter,
    itemFilter,
    purchaseBrandFilter,
    {
      key: 'status',
      label: 'Payment status',
      emptyLabel: 'All statuses',
      type: 'select',
      options: Object.entries(STATUS_WORDS).map(([value, label]) => ({ value, label })),
    },
    {
      key: 'kind',
      label: 'Bills',
      emptyLabel: 'Goods and expense bills',
      type: 'select',
      // As the two screens split them (lib/billKind): what was bought, not whether a receipt was picked.
      options: [
        { value: 'GOODS', label: 'Goods bills (Purchase Bills)' },
        { value: 'EXPENSE', label: 'Expense bills (Expenses)' },
      ],
    },
    {
      key: 'warehouseId',
      label: 'Location',
      type: 'select',
      // As the Expenses screen's Location: a godown, or head office for a bill booked to none.
      options: [{ value: 'none', label: 'Head office' }],
      optionsFrom: 'warehouses',
    },
    {
      key: 'overdue',
      label: 'Overdue only',
      type: 'boolean',
      help: 'Only bills past their due date and not settled',
    },
    searchFilter,
  ],
  /*
   * The workbook's columns, in order: every field the register has, one to a
   * column, so the sheet can be sorted and filtered and added up.
   *
   * A bill's number, dates and supplier repeat on each of its lines, so
   * filtering to one supplier keeps all of their lines. Its money does not:
   * that is on the first line only, so a column's sum is the register's total
   * and never a bill counted once per line.
   */
  columns: [
    { key: 'sr', label: 'Sr. No.', type: 'integer', width: 7 },
    { key: 'billNumber', label: 'Purchase Bill No.', type: 'text', width: 15 },
    { key: 'billDate', label: 'Purchase Bill Date', type: 'date', width: 11 },
    // The PO and GRN the bill is for, straight after it (owner, 15 Dec 2026).
    { key: 'poNumber', label: 'PO No.', type: 'text', width: 15 },
    { key: 'grnNumber', label: 'GRN No.', type: 'text', width: 15 },
    { key: 'supplierInvoiceNo', label: 'Supplier Bill No.', type: 'text', width: 17 },
    { key: 'supplierInvoiceDate', label: 'Supplier Bill Date', type: 'date', width: 11 },
    { key: 'supplier', label: 'Supplier', type: 'text', width: 30 },
    { key: 'gstin', label: 'GSTIN', type: 'text', width: 17 },
    // Where the supplier is, where the goods were supplied to, and so which GST applies (14 Dec 2026).
    { key: 'supplierState', label: 'Supplier State', type: 'text', width: 20 },
    { key: 'placeOfSupply', label: 'Place of Supply', type: 'text', width: 20 },
    { key: 'taxType', label: 'Tax Type', type: 'text', width: 22 },
    { key: 'itemCode', label: 'Item Code', type: 'text', width: 13 },
    { key: 'item', label: 'Item / Quality', type: 'text', width: 28 },
    ...shadeColumns,
    { key: 'description', label: 'Description', type: 'text', width: 24 },
    { key: 'hsn', label: 'HSN', type: 'text', width: 9 },
    { key: 'gstRate', label: 'GST %', type: 'percent', width: 7 },
    { key: 'qty', label: 'Qty', type: 'qty', unitKey: 'unit', total: 'sum', width: 11 },
    { key: 'unit', label: 'Unit', type: 'text', width: 6 },
    { key: 'rate', label: 'Rate', type: 'money', total: 'none', width: 10 },
    { key: 'gross', label: 'Gross Amount', type: 'money', total: 'sum', width: 14 },
    { key: 'addLess', label: 'Add / Less', type: 'money', total: 'sum', width: 12 },
    { key: 'taxable', label: 'Taxable Amount', type: 'money', total: 'sum', width: 14 },
    { key: 'nonGst', label: 'Charges without GST', type: 'money', total: 'sum', width: 12 },
    { key: 'cgst', label: 'CGST', type: 'money', total: 'sum', width: 12 },
    { key: 'sgst', label: 'SGST', type: 'money', total: 'sum', width: 12 },
    { key: 'igst', label: 'IGST', type: 'money', total: 'sum', width: 12 },
    { key: 'gst', label: 'Total GST', type: 'money', total: 'sum', width: 12 },
    { key: 'roundOff', label: 'Round Off', type: 'money', total: 'sum', width: 9 },
    { key: 'total', label: 'Bill Total', type: 'money', total: 'sum', width: 14 },
    { key: 'tds', label: 'TDS', type: 'money', total: 'sum', width: 11 },
    { key: 'tdsSection', label: 'TDS Section', type: 'text', width: 9 },
    { key: 'adjusted', label: 'Adjusted by Notes', type: 'money', total: 'sum', width: 12 },
    { key: 'paid', label: 'Paid', type: 'money', total: 'sum', width: 14 },
    { key: 'balance', label: 'Outstanding', type: 'money', total: 'sum', width: 14 },
    {
      key: 'status',
      label: 'Payment Status',
      type: 'badge',
      badges: STATUS_WORDS,
      badgeTones: STATUS_TONE,
      width: 12,
    },
    { key: 'dueDate', label: 'Due Date', type: 'date', width: 11 },
    { key: 'reverseCharge', label: 'Reverse Charge', type: 'text', width: 9 },
    { key: 'addLessDetails', label: 'Add / Less Details', type: 'text', width: 28 },
    { key: 'narration', label: 'Narration', type: 'text', width: 36 },
  ],

  /** The Summary tab's extract: the bills that account for the money. */
  summary: {
    title: 'Biggest bills in this period',
    columns: ['billDate', 'supplierInvoiceNo', 'supplier', 'taxable', 'total', 'balance', 'status'],
    by: 'total',
    limit: 12,
  },

  /**
   * By supplier: billed, settled, and what is left of it. A bill's money is on
   * its first line only, so grouping the lines adds each bill up once.
   */
  pivot: {
    rows: 'supplier',
    values: ['taxable', 'gst', 'total', 'paid', 'balance'],
    slicers: ['status'],
    note: 'What each supplier billed, what has gone out to them, and what is still to go.',
  },

  register: {
    documentKey: 'billNumber',
    noun: { one: 'bill', many: 'bills' },
    lineKeys: [
      'poNumber',
      'grnNumber',
      'itemCode',
      'item',
      'designNo',
      'colour',
      'size',
      'description',
      'hsn',
      'gstRate',
      'qty',
      'unit',
      'rate',
      'gross',
      'addLess',
      'taxable',
      'nonGst',
      'cgst',
      'sgst',
      'igst',
      'gst',
    ],
    /*
     * Every field in a column of its own, on screen and on paper (owner, 14 Dec 2026): the
     * date beside the bill number, the GSTIN beside the supplier, SGST beside CGST, the
     * add/less, round off, TDS and narration each in a column — no longer stacked or printed
     * as a note under the bill. Columns puts away what a reader does not need; a register
     * wider than an A4 holds prints on an A3.
     */
    separateColumns: true,
    void: { key: 'status', value: 'CANCELLED', word: 'cancelled' },
    monthKey: 'billDate',
  },

  async run({ tx, params, rowCap }) {
    // A parent picked brings every one of its variants.
    const itemIds = await itemAndVariants(tx, params.itemId)
    // Goods bills or expense bills; an unknown value refused in words (audit 14 Dec 2026: the Bills screen's
    // Report had no way to ask for goods bills only, so it listed expense bills the screen does not show).
    const kind = oneOrMany<'GOODS' | 'EXPENSE'>(params.kind, ['GOODS', 'EXPENSE'], 'kind of bill')
    const kindWhere: Prisma.PurchaseInvoiceWhereInput[] = [
      ...(kind?.length === 1 ? [kind[0] === 'EXPENSE' ? EXPENSE_BILL : GOODS_BILL] : []),
      // Bought for a brand: the bill listed whole, as the Item filter lists it.
      ...(params.brandId ? [billOfBrand(params.brandId)] : []),
    ]
    const where: Prisma.PurchaseInvoiceWhereInput = {
      ...(params.supplierId ? { supplierId: params.supplierId } : {}),
      ...(params.warehouseId ? { warehouseId: params.warehouseId === 'none' ? null : params.warehouseId } : {}),
      ...(params.status
        ? { status: params.status as Prisma.EnumInvoiceStatusFilter['equals'] }
        : {}),
      ...((): Prisma.PurchaseInvoiceWhereInput => {
        const range = dayRange(params)
        return range ? { billDate: range } : {}
      })(),
      // The same clauses the Purchase Bills list runs, so the Export button on
      // that screen reports on exactly the rows it is showing. A bill with a
      // line for the item is listed whole: its totals are the bill's, and
      // printing only the one line beside them would not add up.
      ...(itemIds ? { lines: { some: { itemId: { in: itemIds } } } } : {}),
      // An AND rather than two more top-level keys: `status` is already set
      // above when the picker chose one, and a second `status` in the same
      // object silently replaces the first. Under AND, asking for PAID and
      // overdue at once correctly returns nothing instead of quietly
      // returning one of the two filters the reader did not ask for.
      ...(params.overdue === 'true' || kindWhere.length
        ? {
            AND: [
              ...(params.overdue === 'true'
                ? ([{ dueDate: { lt: new Date() } }, { status: { in: ['UNPAID', 'PARTIAL'] } }] satisfies Prisma.PurchaseInvoiceWhereInput[])
                : []),
              ...kindWhere,
            ],
          }
        : {}),
      ...(params.q
        ? {
            OR: [
              { billNumber: { contains: params.q, mode: 'insensitive' as const } },
              { supplierInvoiceNo: { contains: params.q, mode: 'insensitive' as const } },
              { supplier: { name: { contains: params.q, mode: 'insensitive' as const } } },
            ],
          }
        : {}),
    }

    /*
     * Rows are lines, so the cap is counted in lines. Measured before anything
     * is fetched, so a cut can be reported against what was really there: a
     * live bill prints a row per line (one, if it somehow has none) and a
     * cancelled bill prints one row however many lines it had.
     */
    const live: Prisma.PurchaseInvoiceWhereInput = {
      AND: [where, { status: { not: 'CANCELLED' } }],
    }
    const [lineRows, chargeRows, emptyBills, cancelledBills] = await Promise.all([
      tx.purchaseInvoiceLine.count({ where: { bill: live } }),
      // A charge prints a row of its own on a bill with lines.
      tx.purchaseInvoiceCharge.count({ where: { bill: { AND: [live, { lines: { some: {} } }] } } }),
      tx.purchaseInvoice.count({ where: { AND: [live, { lines: { none: {} } }] } }),
      tx.purchaseInvoice.count({ where: { AND: [where, { status: 'CANCELLED' }] } }),
    ])
    const totalRows = lineRows + chargeRows + emptyBills + cancelledBills

    const bills = await tx.purchaseInvoice.findMany({
      where,
      take: rowCap,
      orderBy: [{ billDate: 'asc' }, { billNumber: 'asc' }],
      select: {
        billNumber: true,
        supplierInvoiceNo: true,
        supplierInvoiceDate: true,
        billDate: true,
        dueDate: true,
        taxableAmount: true,
        cgst: true,
        sgst: true,
        igst: true,
        roundOff: true,
        totalAmount: true,
        tdsSection: true,
        tdsAmount: true,
        noteAdjustment: true,
        paidAmount: true,
        balanceAmount: true,
        // TDS kept back when paying: part of what settles the bill, and in neither Paid (cash) nor the bill's TDS.
        payments: { where: { status: 'POSTED' }, select: { tdsAmount: true } },
        status: true,
        isReverseCharge: true,
        notes: true,
        supplier: { select: { name: true, gstin: true, stateCode: true } },
        po: { select: { poNumber: true, placeOfSupplyCode: true } },
        charges: {
          select: { amount: true, gstRate: true, cgst: true, sgst: true, igst: true, chargeType: { select: { name: true } } },
        },
        lines: {
          orderBy: { sortOrder: 'asc' },
          select: {
            description: true,
            hsnCode: true,
            qty: true,
            unitPrice: true,
            uomFactor: true,
            gstRate: true,
            taxableValue: true,
            cgst: true,
            sgst: true,
            igst: true,
            item: { select: { code: true, name: true, ...ITEM_SHADE, uom: { select: { symbol: true } } } },
            poLine: { select: { po: { select: { poNumber: true } } } },
            grnLine: { select: { grn: { select: { grnNumber: true } }, poLine: { select: { po: { select: { poNumber: true } } } } } },
          },
        },
      },
    })

    const rows: Array<Record<string, unknown>> = []

    /** A line's own PO: the order line it bills, or the order line of the receipt line it bills; the bill's PO last. */
    type BillRow = (typeof bills)[number]
    const poOf = (b: BillRow, l: BillRow['lines'][number]) => l.poLine?.po.poNumber ?? l.grnLine?.poLine?.po.poNumber ?? b.po?.poNumber ?? ''

    // Our own state: the place of supply of goods delivered to us, unless the PO named another.
    const company = await tx.company.findFirst({ select: { stateCode: true, gstin: true } })
    const ownState = company?.stateCode ?? fromGstin(company?.gstin)?.stateCode ?? null
    const stateOf = (code?: string | null) => (code ? `${code} – ${stateName(code) ?? 'unknown state'}` : '')

    for (const [n, b] of bills.entries()) {
      const cancelled = b.status === 'CANCELLED'
      const lines = cancelled ? [] : b.lines
      // A whole bill or none of it: half a bill under the cap would print
      // totals that its own lines do not add up to.
      if (rows.length + (lines.length ? lines.length + b.charges.length : 1) > rowCap) break

      const document = {
        sr: n + 1,
        billNumber: b.billNumber,
        billDate: b.billDate,
        supplierInvoiceNo: b.supplierInvoiceNo,
        supplierInvoiceDate: b.supplierInvoiceDate,
        supplier: b.supplier?.name ?? '',
        gstin: b.supplier?.gstin ?? '',
        supplierState: stateOf(b.supplier?.stateCode ?? fromGstin(b.supplier?.gstin)?.stateCode),
        placeOfSupply: stateOf(b.po?.placeOfSupplyCode ?? ownState),
        // Short, so the column stays one line: CGST + SGST within the state, IGST across.
        taxType: cancelled ? '' : Number(b.igst) > 0 ? 'IGST' : Number(b.cgst) + Number(b.sgst) > 0 ? 'CGST + SGST' : 'No GST',
        // Every PO the bill draws on; each line row then names its own.
        poNumber: [...new Set(b.lines.map((l) => poOf(b, l)).filter(Boolean))].join(', ') || (b.po?.poNumber ?? ''),
        status: b.status,
        dueDate: b.dueDate,
      }

      // Cancelled: listed, so the numbering has no gap, and carrying no
      // figures, so nothing can count it. Why it went is in its narration.
      if (cancelled) {
        rows.push({ ...document, narration: b.notes ?? '', note: b.notes ?? '' })
        continue
      }

      // Quantities here are in pieces; a line bought in a pack is priced per it, so its rate per piece.
      const ratePerPiece = (l: (typeof lines)[number]) => Number(l.unitPrice) / (Number(l.uomFactor) || 1)
      const gross = lines.map((l) => round2(Number(l.qty) * ratePerPiece(l)))
      const grossTotal = round2(gross.reduce((s, g) => s + g, 0))
      // A charge with no GST on it is not part of the GST base: it is printed on its own.
      const noGst = (c: (typeof b.charges)[number]) => Number(c.cgst) + Number(c.sgst) + Number(c.igst) === 0
      const nonGst = round2(b.charges.filter(noGst).reduce((s, c) => s + Number(c.amount), 0))
      const billTaxable = Number(b.taxableAmount)
      const taxable = round2(billTaxable - nonGst)
      const cgst = Number(b.cgst)
      const sgst = Number(b.sgst)
      const igst = Number(b.igst)
      const roundOff = Number(b.roundOff)
      const billTds = Number(b.tdsAmount)
      const paymentTds = round2(b.payments.reduce((s, p) => s + Number(p.tdsAmount), 0))
      // All TDS on the bill, so the row adds across: Total − TDS − Adjusted − Paid = Outstanding (audit 14 Dec 2026).
      const tds = round2(billTds + paymentTds)
      const adjusted = Number(b.noteAdjustment)

      /*
       * Add/less is whatever takes the lines' gross to the bill's taxable
       * value: charges on, discounts off. Worked from the two stored figures
       * rather than re-priced, so it is exactly the gap between them and the
       * row adds up to the paisa.
       */
      const addLess = round2(taxable - grossTotal)
      const chargeTotal = round2(b.charges.reduce((s, c) => s + Number(c.amount), 0))
      const discount = round2(grossTotal + chargeTotal - billTaxable)
      const addLessParts = [
        ...b.charges.map((c) => `${c.chargeType.name} ${signed(Number(c.amount))}${noGst(c) ? ' (no GST)' : ''}`),
        ...(Math.abs(discount) >= 0.01 ? [`Discount ${signed(-discount)}`] : []),
      ]

      const narration = b.notes?.trim() ?? ''
      // What the printed columns cannot show but a reader checking the row
      // needs: why it does not simply add across.
      const note = [
        ...addLessParts,
        Math.abs(roundOff) >= 0.01 ? `Round off ${signed(roundOff)}` : '',
        billTds > 0 ? `TDS${b.tdsSection ? ` ${b.tdsSection}` : ''} ${money(billTds)}` : '',
        paymentTds > 0 ? `TDS at payment ${money(paymentTds)}` : '',
        Math.abs(adjusted) >= 0.01 ? `Adjusted by notes ${money(adjusted)}` : '',
        b.isReverseCharge ? 'Reverse charge: the GST is ours to pay and is not in the bill total' : '',
        narration,
      ]
        .filter(Boolean)
        .join(' · ')

      // What only the bill as a whole has: printed on its first row.
      const billLevel = {
        roundOff,
        total: Number(b.totalAmount),
        tds,
        adjusted,
        paid: Number(b.paidAmount),
        balance: Number(b.balanceAmount),
        tdsSection: billTds > 0 ? (b.tdsSection ?? '') : '',
        reverseCharge: b.isReverseCharge ? 'Yes' : '',
        addLessDetails: addLessParts.join(', '),
        narration,
        note,
      }

      if (lines.length === 0) {
        rows.push({ ...document, addLess, taxable, nonGst, cgst, sgst, igst, gst: round2(cgst + sgst + igst), ...billLevel })
        continue
      }

      /*
       * Each line its own taxable value (after its share of any discount) and GST, as the bill priced it;
       * each charge a row of its own. The rows then add down to the bill: Σ Taxable = its GST base, Σ GST =
       * its GST, Σ Charges without GST, and Taxable + GST + those + Round Off = Bill Total.
       */
      const lineRows: Array<Record<string, unknown>> = lines.map((l, i) => {
        const description = l.description?.trim() ?? ''
        const lineTaxable = round2(Number(l.taxableValue))
        const [lc, ls, li] = [Number(l.cgst), Number(l.sgst), Number(l.igst)]
        return {
          ...document,
          poNumber: poOf(b, l),
          grnNumber: l.grnLine?.grn.grnNumber ?? '',
          itemCode: l.item.code,
          item: l.item.name,
          ...shadeOf(l.item),
          // Only when it says something the item's own name does not.
          description: description && description !== l.item.name ? description : '',
          hsn: l.hsnCode ?? '',
          gstRate: Number(l.gstRate) / 100,
          qty: Number(l.qty),
          unit: l.item.uom?.symbol ?? '',
          rate: round2(ratePerPiece(l)),
          gross: gross[i],
          addLess: round2(lineTaxable - gross[i]),
          taxable: lineTaxable,
          cgst: lc,
          sgst: ls,
          igst: li,
          gst: round2(lc + ls + li),
        }
      })
      const chargeRows: Array<Record<string, unknown>> = b.charges.map((c) => {
        const free = noGst(c)
        const [cc, cs, ci] = [Number(c.cgst), Number(c.sgst), Number(c.igst)]
        return {
          ...document,
          item: c.chargeType.name,
          description: free ? 'Charge — no GST' : 'Charge',
          gstRate: free ? null : Number(c.gstRate) / 100,
          addLess: free ? null : round2(Number(c.amount)),
          taxable: free ? null : round2(Number(c.amount)),
          nonGst: free ? round2(Number(c.amount)) : null,
          cgst: free ? null : cc,
          sgst: free ? null : cs,
          igst: free ? null : ci,
          gst: free ? null : round2(cc + cs + ci),
        }
      })
      const billRows = [...lineRows, ...chargeRows]
      // Paise the bill rounded at its own level (never more than a few): kept on its first row, so every
      // column still adds to the bill's own figure.
      const sum = (k: string) => billRows.reduce((t, r) => t + Number(r[k] ?? 0), 0)
      const first = billRows[0]
      for (const [k, want] of [['taxable', taxable], ['cgst', cgst], ['sgst', sgst], ['igst', igst]] as const) {
        const gap = round2(want - sum(k))
        if (Math.abs(gap) >= 0.01) first[k] = round2(Number(first[k] ?? 0) + gap)
      }
      first.addLess = round2(Number(first.taxable ?? 0) - Number(first.gross ?? 0))
      first.gst = round2(Number(first.cgst ?? 0) + Number(first.sgst ?? 0) + Number(first.igst ?? 0))
      Object.assign(first, billLevel)
      rows.push(...billRows)
    }

    // One entry per bill: its rows added up, and the figures only its first row carries.
    const byBill = new Map<string, Array<Record<string, unknown>>>()
    for (const r of rows) byBill.set(String(r.billNumber), [...(byBill.get(String(r.billNumber)) ?? []), r])
    const add = (list: Array<Record<string, unknown>>, k: string) => round2(list.reduce((t, r) => t + Number(r[k] ?? 0), 0))
    const perBill: BillFigures[] = [...byBill.values()]
      .map((list) => ({ r: list[0], list }))
      .map(({ r, list }) => ({
        billDate: r.billDate as Date,
        supplier: String(r.supplier ?? ''),
        taxable: add(list, 'taxable'),
        cgst: add(list, 'cgst'),
        sgst: add(list, 'sgst'),
        igst: add(list, 'igst'),
        total: Number(r.total ?? 0),
        paid: Number(r.paid ?? 0),
        balance: Number(r.balance ?? 0),
        status: String(r.status),
        dueDate: (r.dueDate as Date | null) ?? null,
      }))

    return { rows, totalRows, analysis: summaryOf(perBill) }
  },
}

/** One bill's own figures — what the Summary tab adds up, once per bill. */
interface BillFigures {
  billDate: Date
  supplier: string
  taxable: number
  cgst: number
  sgst: number
  igst: number
  total: number
  paid: number
  balance: number
  status: string
  dueDate: Date | null
}

/**
 * The Summary tab: the position, what needs doing, and the charts.
 *
 * Worked from one entry per bill rather than from the register's lines, so a
 * bill of four items is one bill here too.
 */
function summaryOf(bills: BillFigures[]): ReportAnalysis {
  // Cancelled bills are listed but never counted. A cancelled bill is part
  // of what happened; it is not part of what was bought.
  const live = bills.filter((r) => r.status !== 'CANCELLED')
  const cancelled = bills.length - live.length

  const taxable = round2(live.reduce((s, r) => s + r.taxable, 0))
  const gst = round2(live.reduce((s, r) => s + r.cgst + r.sgst + r.igst, 0))
  const billed = round2(live.reduce((s, r) => s + r.total, 0))
  const outstanding = round2(live.reduce((s, r) => s + r.balance, 0))

  const withinState = round2(live.filter((r) => r.cgst > 0).reduce((s, r) => s + r.taxable, 0))
  const otherState = round2(live.filter((r) => r.igst > 0).reduce((s, r) => s + r.taxable, 0))
  const noGst = round2(taxable - withinState - otherState)

  // Past the due date and not settled. Counted here rather than in the
  // panels because it is the one figure on this report somebody has to do
  // something about today.
  const pastDue = live.filter(
    (r) => r.balance > 0 && r.dueDate != null && r.dueDate < new Date()
  )
  const pastDueAmount = round2(pastDue.reduce((s, r) => s + r.balance, 0))

  const bySupplier = new Map<string, number>()
  for (const r of live) bySupplier.set(r.supplier, (bySupplier.get(r.supplier) ?? 0) + r.total)

  const byStatus = Object.keys(STATUS_WORDS)
    .filter((s) => s !== 'CANCELLED')
    .map((s) => ({
      label: STATUS_WORDS[s],
      value: live.filter((r) => r.status === s).length,
      tone: STATUS_TONE[s],
    }))
    .filter((p) => p.value > 0)

  /*
   * The biggest suppliers, and what each of them is made of.
   *
   * Eight, because a stacked bar with three segments needs the bar to be
   * tall enough to divide — past about eight the segments are hairlines and
   * the chart says less than the ranking beside it already did.
   */
  const topSuppliers = [...bySupplier.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([name]) => name)

  const sumBy = (supplier: string, pick: (r: (typeof live)[number]) => number) =>
    round2(live.filter((r) => r.supplier === supplier).reduce((s, r) => s + pick(r), 0))

  const panels: Panel[] = [
    {
      title: 'Biggest suppliers by value billed',
      question: 'ranking',
      format: 'money',
      points: topWithRest(
        [...bySupplier].map(([label, value]) => ({ label, value: round2(value) })),
        8
      ),
      note: 'Bill totals including tax. Cancelled bills are not counted.',
    },
    {
      /*
       * Concentration, which a ranking cannot show.
       *
       * A ranking says who is biggest. This says how much of the mill's
       * buying rests on how few names — the question behind whether a
       * supplier going quiet is an inconvenience or a stoppage.
       */
      title: 'How few suppliers make up the spend',
      question: 'pareto',
      format: 'money',
      points: topWithRest(
        [...bySupplier].map(([label, value]) => ({ label, value: round2(value) })),
        9
      ),
      note: 'The line is the share reached by that supplier and every bigger one, so it ends at 100%.',
    },
    {
      title: 'Settled against still owed, by supplier',
      question: 'split',
      format: 'money',
      points: topSuppliers.map((s) => ({ label: s, value: round2(bySupplier.get(s) ?? 0) })),
      series: [
        { name: 'Paid', values: topSuppliers.map((s) => sumBy(s, (r) => r.paid)), tone: 'good' },
        {
          name: 'Still owed',
          values: topSuppliers.map((s) => sumBy(s, (r) => r.balance)),
          tone: 'warn',
        },
      ],
      note: 'The eight biggest suppliers by value billed.',
    },
    {
      /*
       * The same three-way tax split as the doughnut, but per supplier.
       *
       * The doughnut says how much of the period carries IGST. This says
       * which suppliers it comes from, which is the one a person can act
       * on — an interstate supplier's credit is claimed on a different line
       * of the return.
       */
      title: 'How each supplier was taxed',
      question: 'split',
      format: 'money',
      points: topSuppliers.map((s) => ({ label: s, value: sumBy(s, (r) => r.taxable) })),
      series: [
        {
          name: 'Within the state',
          values: topSuppliers.map((s) =>
            round2(
              live
                .filter((r) => r.supplier === s && r.cgst > 0)
                .reduce((n, r) => n + r.taxable, 0)
            )
          ),
        },
        {
          name: 'Other state (IGST)',
          values: topSuppliers.map((s) =>
            round2(
              live
                .filter((r) => r.supplier === s && r.igst > 0)
                .reduce((n, r) => n + r.taxable, 0)
            )
          ),
        },
        {
          name: 'No GST',
          values: topSuppliers.map((s) =>
            round2(
              live
                .filter((r) => r.supplier === s && r.cgst === 0 && r.igst === 0)
                .reduce((n, r) => n + r.taxable, 0)
            )
          ),
        },
      ],
      note: 'Taxable value, so each bar matches that supplier’s share of the taxable total.',
    },
    {
      title: 'Where the goods were taxed',
      question: 'composition',
      format: 'money',
      points: [
        { label: 'Within the state (CGST+SGST)', value: withinState },
        { label: 'Other state (IGST)', value: otherState },
        { label: 'No GST charged', value: noGst },
      ].filter((p) => p.value > 0),
      note: 'Taxable value, so the three add up to the taxable total above.',
    },
    {
      title: 'Bills by settlement',
      question: 'comparison',
      format: 'integer',
      points: byStatus,
    },
  ]

  const trendPoints = byMonth(
    live,
    (r) => r.billDate,
    (r) => r.taxable
  )

  const biggest = [...bySupplier.entries()].sort((a, b) => b[1] - a[1])[0]
  const insights: string[] = []
  if (biggest && billed > 0) {
    insights.push(
      `${biggest[0]} accounts for ₹${round2(biggest[1]).toLocaleString('en-IN')} of the ₹${billed.toLocaleString('en-IN')} billed — ${Math.round((biggest[1] / billed) * 100)}% of the period.`
    )
  }
  if (otherState > 0 && withinState > 0) {
    insights.push(
      `₹${otherState.toLocaleString('en-IN')} of taxable value came from outside the state and carries IGST, which is claimed separately from the CGST/SGST on the rest.`
    )
  }
  if (outstanding > 0) {
    insights.push(
      `₹${outstanding.toLocaleString('en-IN')} of the ₹${billed.toLocaleString('en-IN')} billed is still owed across ${live.filter((r) => r.balance > 0).length} bills.`
    )
  }
  if (noGst > 0) {
    insights.push(
      `₹${noGst.toLocaleString('en-IN')} of taxable value carries no GST — unregistered suppliers, or bills under reverse charge where the tax is ours to pay.`
    )
  }

  const caveats = [
    'Booked on the bill date, not the date goods arrived. A delivery at the end of one month billed in the next falls in the later month here.',
    cancelled > 0
      ? `${cancelled} cancelled ${cancelled === 1 ? 'bill is' : 'bills are'} listed in the register but counted nowhere in this summary.`
      : 'No cancelled bills fell in this period.',
    'Input credit shown is what the supplier charged. It is not a claim — reconcile against GSTR-2B before filing.',
  ]

  return {
  exceptions: [
    {
      label: 'Past the due date',
      value: pastDueAmount || null,
      format: 'money',
      basis: `across ${pastDue.length} ${pastDue.length === 1 ? 'bill' : 'bills'} already due`,
      tone: 'bad',
    },
    {
      label: 'Still owed',
      value: outstanding || null,
      format: 'money',
      basis: `of ₹${billed.toLocaleString('en-IN')} billed in this period`,
      tone: 'warn',
    },
  ],
  headline:
    live.length === 0
      ? 'No bills were booked in this period.'
      : `₹${billed.toLocaleString('en-IN')} billed across ${live.length} bills from ${bySupplier.size} suppliers.`,
  kpis: [
    {
      label: 'Taxable value',
      value: live.length ? taxable : null,
      format: 'money',
      basis: `across ${live.length} bills`,
    },
    {
      label: 'GST charged',
      value: live.length ? gst : null,
      format: 'money',
      basis: `on ${live.filter((r) => r.cgst + r.sgst + r.igst > 0).length} bills carrying tax`,
    },
    {
      label: 'Average bill',
      value: mean(billed, live.length),
      format: 'money',
      basis: live.length
        ? `${billed.toLocaleString('en-IN')} over ${live.length} bills`
        : 'no bills in this period',
    },
    {
      label: 'Still outstanding',
      value: live.length ? outstanding : null,
      format: 'money',
      basis: `of ₹${billed.toLocaleString('en-IN')} billed`,
      tone: outstanding > 0 ? 'warn' : 'good',
    },
  ],
  trend:
    trendPoints.length > 1
      ? {
          title: 'Taxable value booked, by month',
          valueLabel: 'Taxable value',
          format: 'money',
          points: trendPoints,
        }
      : undefined,
  panels: panels.filter((p) => p.points.length > 0),
  insights,
  caveats,
  }
}

/**
 * The Purchase Register's GST by HSN (owner, 14 Dec 2026: SAB-style). Built from the register's own lines, so
 * the two never disagree: grouped by HSN / SAC, GST rate and unit. A charge has no HSN of its own and is
 * grouped as a charge; charges without GST and cancelled bills carry no GST and are left out.
 */
export const purchaseHsnSummary: ReportDefinition = {
  id: 'purchase-hsn-summary',
  module: 'purchase',
  title: 'HSN Summary',
  description: 'The purchase register’s GST by HSN / SAC code, rate and unit — quantity, taxable value, CGST, SGST and IGST.',
  filters: purchaseRegister.filters,
  columns: [
    { key: 'hsn', label: 'HSN / SAC', type: 'text', width: 16 },
    { key: 'gstRate', label: 'GST %', type: 'percent', width: 8 },
    { key: 'uqc', label: 'UQC', type: 'text', width: 8 },
    { key: 'qty', label: 'Total Qty', type: 'qty', unitKey: 'uqc', total: 'sum' },
    { key: 'taxable', label: 'Taxable Value', type: 'money', total: 'sum' },
    { key: 'cgst', label: 'CGST', type: 'money', total: 'sum' },
    { key: 'sgst', label: 'SGST', type: 'money', total: 'sum' },
    { key: 'igst', label: 'IGST', type: 'money', total: 'sum' },
    { key: 'gst', label: 'Total GST', type: 'money', total: 'sum' },
    { key: 'value', label: 'Total Value', type: 'money', total: 'sum' },
    { key: 'lines', label: 'Lines', type: 'integer', total: 'sum' },
    // One bill can sit under several codes, so this does not add down.
    { key: 'bills', label: 'Bills', type: 'integer', total: 'none' },
  ],
  register: { noun: { one: 'HSN line', many: 'HSN lines' }, separateColumns: true, monthKey: false },

  async run(ctx) {
    const reg = await purchaseRegister.run(ctx)
    type Group = { hsn: string; gstRate: number; uqc: string; qty: number; taxable: number; cgst: number; sgst: number; igst: number; lines: number; bills: Set<string> }
    const groups = new Map<string, Group>()
    for (const r of reg.rows) {
      if (r.status === 'CANCELLED' || r.gstRate == null || r.taxable == null) continue
      const charge = String(r.description ?? '').startsWith('Charge')
      const hsn = charge ? 'Charges (no HSN)' : String(r.hsn || 'No HSN')
      const uqc = charge ? '' : String(r.unit ?? '')
      const key = `${hsn}|${Number(r.gstRate)}|${uqc}`
      const g = groups.get(key) ?? { hsn, gstRate: Number(r.gstRate), uqc, qty: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, lines: 0, bills: new Set<string>() }
      g.qty += charge ? 0 : Number(r.qty ?? 0)
      g.taxable += Number(r.taxable ?? 0)
      g.cgst += Number(r.cgst ?? 0)
      g.sgst += Number(r.sgst ?? 0)
      g.igst += Number(r.igst ?? 0)
      g.lines += 1
      g.bills.add(String(r.billNumber))
      groups.set(key, g)
    }
    const rows = [...groups.values()]
      .sort((a, b) => a.hsn.localeCompare(b.hsn) || a.gstRate - b.gstRate || a.uqc.localeCompare(b.uqc))
      .map((g) => {
        const gst = round2(g.cgst + g.sgst + g.igst)
        return {
          hsn: g.hsn,
          gstRate: g.gstRate,
          uqc: g.uqc,
          qty: g.uqc ? Math.round(g.qty * 1000) / 1000 : null,
          taxable: round2(g.taxable),
          cgst: round2(g.cgst),
          sgst: round2(g.sgst),
          igst: round2(g.igst),
          gst,
          value: round2(g.taxable + gst),
          lines: g.lines,
          bills: g.bills.size,
        }
      })
    const taxable = round2(rows.reduce((t, r) => t + r.taxable, 0))
    const gst = round2(rows.reduce((t, r) => t + r.gst, 0))
    const codes = new Set(rows.map((r) => r.hsn)).size
    return {
      rows,
      analysis: {
        headline: rows.length
          ? `₹${taxable.toLocaleString('en-IN')} taxable and ₹${gst.toLocaleString('en-IN')} GST across ${codes} ${codes === 1 ? 'code' : 'codes'}.`
          : 'No GST on any bill in this period.',
        kpis: [
          { label: 'Taxable value', value: rows.length ? taxable : null, format: 'money', basis: 'on the bills, before GST' },
          { label: 'Total GST', value: rows.length ? gst : null, format: 'money', basis: 'CGST + SGST + IGST' },
          { label: 'HSN / SAC codes', value: rows.length ? codes : null, format: 'integer', basis: `${rows.length} ${rows.length === 1 ? 'line' : 'lines'} by rate and unit` },
        ],
        panels: (
          [
            {
              title: 'Taxable value by HSN',
              question: 'ranking',
              format: 'money',
              points: topWithRest(
                [...new Set(rows.map((r) => r.hsn))].map((h) => ({ label: h, value: round2(rows.filter((r) => r.hsn === h).reduce((t, r) => t + r.taxable, 0)) })),
                10,
              ),
            },
          ] as Panel[]
        ).filter((p) => p.points.length > 0),
        insights: [],
        caveats: [
          'Built from the Purchase Register’s own lines, with its filters: every figure here adds to the register’s.',
          'A charge (freight, packing) carries no HSN of its own and is grouped as a charge. Charges without GST and cancelled bills carry no GST and are left out.',
          ...(reg.totalRows ? [`Built from the first ${reg.rows.length.toLocaleString('en-IN')} register lines: narrow the period for every bill.`] : []),
        ],
      },
    }
  },
}
