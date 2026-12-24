import type { Prisma } from '@prisma/client'
import type { Panel, ReportDefinition } from '../types'
import {
  dateRangeFilters,
  dayRange,
  istDayEnd,
  istDayStart,
  istDaysBetween,
  istYmd,
  mean,
  round2,
  searchFilter,
  supplierFilter,
  topWithRest,
  docNumbers,
  LINE_DOCS_SELECT,
  billOfBrand,
  purchaseBrandFilter,
} from './shared'

/**
 * What is still owed to suppliers, aged.
 *
 * Deliberately a snapshot of today rather than of a period: a payables ageing
 * asks "what do we owe now", and a date range on it produces a figure that is
 * true of no moment at all.
 */

const BUCKETS = ['Not yet due', '1-30 days', '31-60 days', '61-90 days', 'Over 90 days', 'Owed to us'] as const
type Bucket = (typeof BUCKETS)[number]

function bucketFor(days: number, balance = 1): Bucket {
  // Paid more than is owed (a note after payment), or a note with no bill: the supplier owes us.
  if (balance < 0) return 'Owed to us'
  if (days <= 0) return 'Not yet due'
  if (days <= 30) return '1-30 days'
  if (days <= 60) return '31-60 days'
  if (days <= 90) return '61-90 days'
  return 'Over 90 days'
}

export const supplierOutstanding: ReportDefinition = {
  id: 'supplier-outstanding',
  module: 'purchase',
  title: 'Supplier Outstanding',
  description:
    'Every bill still owed, aged from its due date, as on today or on any date you pick (31 March, say) — with what the supplier owes us back: bills paid more than they came to after a note, and posted notes with no bill behind them.',
  filters: [
    // What was owed on this day: payments and notes after it are not counted yet (audit 14 Dec 2026).
    { key: 'asOn', label: 'As on', type: 'date', help: 'Leave blank for today' },
    ...dateRangeFilters,
    supplierFilter,
    purchaseBrandFilter,
    {
      key: 'bucket',
      label: 'Ageing',
      type: 'select',
      options: BUCKETS.map((b) => ({ value: b, label: b })),
    },
    {
      key: 'overdueOnly',
      label: 'Overdue only',
      type: 'boolean',
      help: 'Leave off to include bills that are not yet due',
    },
    searchFilter,
  ],
  columns: [
    { key: 'supplier', label: 'Supplier', type: 'text', width: 30 },
    { key: 'billNumber', label: 'Purchase Bill No.', type: 'text', width: 16 },
    { key: 'supplierInvoiceNo', label: 'Supplier Bill No.', type: 'text', width: 18 },
    // A posted note with no bill behind it is a row of its own: its number here, not as a bill's.
    { key: 'noteNumber', label: 'Note No.', type: 'text', width: 14 },
    { key: 'supplierNoteNo', label: 'Supplier Note No.', type: 'text', width: 16 },
    { key: 'poNumbers', label: 'PO No(s).', type: 'text', width: 18 },
    { key: 'grnNumbers', label: 'GRN No(s).', type: 'text', width: 18 },
    { key: 'billDate', label: 'Bill / Note Date', type: 'date', width: 14 },
    { key: 'dueDate', label: 'Due Date', type: 'date', width: 14 },
    { key: 'daysOverdue', label: 'Days Overdue', type: 'integer', width: 13 },
    { key: 'bucket', label: 'Ageing', type: 'text', width: 14 },
    { key: 'total', label: 'Bill Total', type: 'money', total: 'sum' },
    // So a row adds across: Bill Total − TDS − Adjusted by Notes − Paid = Outstanding (audit 14 Dec 2026).
    { key: 'tds', label: 'TDS', type: 'money', total: 'sum' },
    { key: 'adjusted', label: 'Adjusted by Notes', type: 'money', total: 'sum' },
    { key: 'paid', label: 'Paid', type: 'money', total: 'sum' },
    { key: 'balance', label: 'Outstanding', type: 'money', total: 'sum' },
    { key: 'isMsme', label: 'MSME', type: 'text', width: 8 },
  ],

  summary: {
    title: 'Largest balances still owed',
    columns: ['supplier', 'supplierInvoiceNo', 'dueDate', 'daysOverdue', 'total', 'balance', 'isMsme'],
    by: 'balance',
    limit: 12,
  },

  /**
   * By supplier, with ageing and MSME on slicers.
   *
   * Those two are what turn this from a list into a decision: the ageing band
   * says which money has waited longest, and MSME says which of it carries a
   * statutory clock rather than a conversation.
   */
  pivot: {
    rows: 'supplier',
    values: ['balance', 'total', 'paid'],
    slicers: ['bucket', 'isMsme'],
    note: 'What is still owed, by supplier. Ageing narrows it to one band; MSME to the suppliers with a statutory payment clock.',
  },

  // Printed as a register, one row to a line; its totals count bills.
  // Every field in a column of its own (owner, 14 Dec 2026).
  register: { noun: { one: 'bill', many: 'bills' }, separateColumns: true },

  async run({ tx, params, rowCap }) {
    const range = dayRange(params)
    // The day it is worked as on: today unless asked. To the end of that day, in India.
    const asOnYmd = params.asOn || istYmd(new Date())
    const asOnEnd = istDayEnd(asOnYmd)
    const byAsOn = Boolean(params.asOn)
    const search = params.q
      ? {
          OR: [
            { billNumber: { contains: params.q, mode: 'insensitive' as const } },
            { supplierInvoiceNo: { contains: params.q, mode: 'insensitive' as const } },
            { supplier: { name: { contains: params.q, mode: 'insensitive' as const } } },
          ],
        }
      : {}
    const where: Prisma.PurchaseInvoiceWhereInput = byAsOn
      ? {
          // As on a past day: every bill booked by then, whatever has been paid on it since.
          status: { not: 'CANCELLED' },
          billDate: { ...(range ?? {}), lte: range?.lte && range.lte < asOnEnd ? range.lte : asOnEnd },
          ...(params.supplierId ? { supplierId: params.supplierId } : {}),
          ...(params.brandId ? { AND: [billOfBrand(params.brandId)] } : {}),
          ...search,
        }
      : {
          // Today: what is still owed, and paid bills a note took below nothing (the supplier owes us).
          OR: [{ status: { in: ['UNPAID', 'PARTIAL'] } }, { status: 'PAID', noteAdjustment: { gt: 0 } }],
          ...(params.supplierId ? { supplierId: params.supplierId } : {}),
          ...(params.brandId ? { AND: [billOfBrand(params.brandId)] } : {}),
          // The same clauses the Supplier Payments screen runs, so the Export
          // button there reports on exactly the bills it is showing.
          ...(range ? { billDate: range } : {}),
          ...search,
        }

    const totalRows = await tx.purchaseInvoice.count({ where })
    const bills = await tx.purchaseInvoice.findMany({
      where,
      take: rowCap,
      orderBy: [{ dueDate: 'asc' }, { billDate: 'asc' }],
      select: {
        billNumber: true,
        supplierInvoiceNo: true,
        billDate: true,
        dueDate: true,
        totalAmount: true,
        tdsAmount: true,
        noteAdjustment: true,
        paidAmount: true,
        balanceAmount: true,
        // TDS kept back when paying (and pending TDS taken there): not in the bill's own TDS, nor in Paid, which is cash.
        payments: { where: { status: 'POSTED' }, select: { paymentDate: true, amount: true, tdsAmount: true } },
        // Advances set off against the bill count as paid, as in the bill's own Paid (none on most bills).
        advanceSetOffs: { select: { amount: true, setOffDate: true } },
        adjustments: { where: { status: 'POSTED' }, select: { effect: true, totalAmount: true, postedAt: true, noteDate: true } },
        supplier: { select: { name: true, isMsme: true } },
        po: { select: { poNumber: true } },
        lines: { select: LINE_DOCS_SELECT },
      },
    })

    /** What a posted note does to what we owe: a reduction is +, an increase −. */
    const signed = (n: { effect: string; totalAmount: unknown }) => (n.effect === 'REDUCES_PAYABLE' ? 1 : n.effect === 'INCREASES_PAYABLE' ? -1 : 0) * Number(n.totalAmount)
    const onOrBefore = (d: Date | null | undefined) => !!d && d <= asOnEnd

    let rows = bills.map((b) => {
      // As on a past day the figures are rebuilt from the bill's documents up to it; today they are the bill's own.
      const pays = byAsOn ? b.payments.filter((p) => onOrBefore(p.paymentDate)) : b.payments
      const setOffs = b.advanceSetOffs.filter((s) => onOrBefore(s.setOffDate)).reduce((s, x) => s + Number(x.amount), 0)
      const paid = byAsOn ? round2(pays.reduce((s, p) => s + Number(p.amount), 0) + setOffs) : Number(b.paidAmount)
      const paymentTds = pays.reduce((s, p) => s + Number(p.tdsAmount), 0)
      const adjusted = byAsOn ? round2(b.adjustments.filter((n) => onOrBefore(n.postedAt ?? n.noteDate)).reduce((s, n) => s + signed(n), 0)) : Number(b.noteAdjustment)
      const tds = round2(Number(b.tdsAmount) + paymentTds)
      // Total − TDS − notes − paid: below nothing when a note came after the bill was paid.
      const balance = round2(Number(b.totalAmount) - tds - adjusted - paid)
      // Aged from the due date where the supplier gave terms and from the
      // bill date where they did not — an undated bill is not "not yet due",
      // it is due now. Counted in India's days (the live API runs on UTC).
      const asOnDay = istDayStart(asOnYmd)
      const days = istDaysBetween(b.dueDate ?? b.billDate, asOnDay)
      return {
        supplier: b.supplier?.name ?? '',
        billNumber: b.billNumber,
        supplierInvoiceNo: b.supplierInvoiceNo ?? '',
        noteNumber: '',
        supplierNoteNo: '',
        ...docNumbers(b.lines, b.po?.poNumber),
        billDate: b.billDate,
        dueDate: b.dueDate,
        daysOverdue: balance > 0 && days > 0 ? days : 0,
        bucket: bucketFor(days, balance),
        total: Number(b.totalAmount),
        tds,
        adjusted,
        paid,
        balance,
        isMsme: b.supplier?.isMsme ? 'Yes' : '',
        /** Days since the bill: the MSME clock runs from it, not from the due date. */
        daysSinceBill: istDaysBetween(b.billDate, asOnDay),
      }
    }).filter((r) => Math.abs(r.balance) >= 0.005)

    // Posted notes with no bill behind them: what they take off is owed to us until set against a bill.
    // A note with no bill has no PO behind it, so no brand: none with a brand picked.
    const loose = params.brandId ? [] : await tx.purchaseNote.findMany({
      where: {
        billId: null,
        status: 'POSTED',
        ...(params.supplierId ? { supplierId: params.supplierId } : {}),
        ...(byAsOn ? { OR: [{ postedAt: { lte: asOnEnd } }, { postedAt: null, noteDate: { lte: asOnEnd } }] } : {}),
        ...(params.q ? { OR: [{ noteNumber: { contains: params.q, mode: 'insensitive' as const } }, { supplier: { name: { contains: params.q, mode: 'insensitive' as const } } }] } : {}),
      },
      select: { noteNumber: true, supplierDocNo: true, noteDate: true, effect: true, totalAmount: true, supplier: { select: { name: true, isMsme: true } } },
    })
    for (const n of loose) {
      const value = round2(signed(n))
      if (Math.abs(value) < 0.005) continue
      rows.push({
        supplier: n.supplier.name,
        billNumber: '',
        supplierInvoiceNo: '',
        noteNumber: n.noteNumber,
        supplierNoteNo: n.supplierDocNo ?? '',
        poNumbers: '',
        grnNumbers: '',
        billDate: n.noteDate,
        dueDate: null,
        daysOverdue: 0,
        bucket: bucketFor(0, -value),
        total: 0,
        tds: 0,
        adjusted: value,
        paid: 0,
        balance: round2(-value),
        isMsme: n.supplier.isMsme ? 'Yes' : '',
        daysSinceBill: 0,
      })
    }

    if (params.overdueOnly === 'true') rows = rows.filter((r) => r.daysOverdue > 0)
    // The band is worked out from the due date after the rows come back, so
    // it is filtered here rather than in SQL — the same place `overdueOnly`
    // has always been applied, and for the same reason.
    if (params.bucket) rows = rows.filter((r) => r.bucket === params.bucket)

    const owing = rows.filter((r) => r.balance > 0)
    const owed = round2(owing.reduce((s, r) => s + r.balance, 0))
    const owedToUs = round2(-rows.filter((r) => r.balance < 0).reduce((s, r) => s + r.balance, 0))
    const overdue = rows.filter((r) => r.daysOverdue > 0)
    const overdueAmount = round2(overdue.reduce((s, r) => s + r.balance, 0))
    const oldest = rows.reduce((m, r) => Math.max(m, r.daysOverdue), 0)

    // MSME suppliers must be paid within 45 days of the bill by law (MSMED Act s.15),
    // so anything past it is the one thing on this sheet that draws red. Counted from
    // the bill, not the due date (audit 14 Dec 2026: from the due date it fired at day 90).
    const msmeLate = rows.filter((r) => r.isMsme === 'Yes' && r.daysSinceBill > 45)
    const msmeLateAmount = round2(msmeLate.reduce((s, r) => s + r.balance, 0))

    const ageing = BUCKETS.filter((b) => b !== 'Owed to us').map((b) => ({
      label: b,
      value: round2(rows.filter((r) => r.bucket === b).reduce((s, r) => s + r.balance, 0)),
      exception: b === 'Over 90 days',
    })).filter((p) => p.value > 0)

    const bySupplier = new Map<string, number>()
    for (const r of owing) bySupplier.set(r.supplier, (bySupplier.get(r.supplier) ?? 0) + r.balance)

    const insights: string[] = []
    if (overdueAmount > 0) {
      insights.push(
        `₹${overdueAmount.toLocaleString('en-IN')} is past its date across ${overdue.length} bills — ${owed > 0 ? Math.round((overdueAmount / owed) * 100) : 0}% of everything owed.`
      )
    }
    if (msmeLate.length) {
      insights.push(
        `${msmeLate.length} MSME ${msmeLate.length === 1 ? 'bill is' : 'bills are'} past 45 days, holding ₹${msmeLateAmount.toLocaleString('en-IN')}. Interest is payable on these by law.`
      )
    }
    const worst = [...bySupplier.entries()].sort((a, b) => b[1] - a[1])[0]
    if (worst) {
      insights.push(`Most is owed to ${worst[0]} — ₹${round2(worst[1]).toLocaleString('en-IN')}.`)
    }
    if (rows.length && overdueAmount === 0) {
      insights.push('Nothing is past its date. Everything owed is still within terms.')
    }
    if (owedToUs > 0) {
      insights.push(`Suppliers owe us ₹${owedToUs.toLocaleString('en-IN')} back — bills paid more than they came to after a note, or notes with no bill. Set it against their next bill or ask for a refund.`)
    }

    return {
      rows,
      /*
       * Only when the cap actually bit.
       *
       * `totalRows` counts what the query matched; the overdue and ageing
       * filters run afterwards, on the mapped rows, because the band is
       * worked out from the due date rather than stored. So `rows.length` is
       * routinely below `totalRows` with nothing having been truncated — and
       * the engine reads a gap between those two as truncation and puts
       * _PARTIAL in the file name. Asking whether the fetch hit the ceiling
       * is the question that was actually meant.
       */
      totalRows: bills.length >= rowCap ? totalRows : undefined,
      analysis: {
        exceptions: [
          {
            label: 'MSME past 45 days',
            value: msmeLateAmount || null,
            format: 'money',
            basis: `across ${msmeLate.length} ${msmeLate.length === 1 ? 'bill' : 'bills'} — interest accrues by law`,
            tone: 'bad',
          },
          {
            label: 'Past the due date',
            value: overdueAmount || null,
            format: 'money',
            basis: `across ${overdue.length} ${overdue.length === 1 ? 'bill' : 'bills'}`,
            tone: 'bad',
          },
          {
            label: 'Oldest unpaid',
            value: oldest || null,
            format: 'days',
            basis: 'past its due date',
            tone: 'warn',
          },
        ],
        headline:
          rows.length === 0
            ? 'Nothing is outstanding — every supplier bill is paid in full.'
            : `₹${owed.toLocaleString('en-IN')} owed across ${rows.length} bills to ${bySupplier.size} suppliers.`,
        kpis: [
          {
            label: 'Total outstanding',
            value: rows.length ? owed : null,
            format: 'money',
            basis: `across ${rows.length} unpaid bills`,
          },
          {
            label: 'Past its date',
            value: rows.length ? overdueAmount : null,
            format: 'money',
            basis: `${overdue.length} of ${rows.length} bills`,
            tone: overdueAmount > 0 ? 'warn' : 'good',
          },
          {
            label: 'Oldest',
            value: rows.length ? oldest : null,
            format: 'days',
            basis: oldest > 0 ? 'past due on the longest-standing bill' : 'nothing is past due',
            tone: oldest > 90 ? 'bad' : oldest > 0 ? 'warn' : 'good',
          },
          {
            label: 'Average bill owed',
            value: mean(owed, rows.length),
            format: 'money',
            basis: rows.length
              ? `₹${owed.toLocaleString('en-IN')} over ${rows.length} bills`
              : 'nothing outstanding',
          },
        ],
        panels: (
          [
            {
              title: 'What is owed, by age',
              question: 'ageing',
              format: 'money',
              points: ageing,
              note: 'Aged from the due date, or from the bill date where the supplier gave no terms.',
            },
            {
              title: 'Who is owed most',
              question: 'ranking',
              format: 'money',
              points: topWithRest(
                [...bySupplier].map(([label, value]) => ({ label, value: round2(value) })),
                8
              ),
            },
            {
              /*
               * How concentrated the debt is.
               *
               * The ranking says who is owed most. This says how many
               * conversations it would take to clear most of what is owed —
               * which is the question when cash is short.
               */
              title: 'How few suppliers the debt sits with',
              question: 'pareto',
              format: 'money',
              points: topWithRest(
                [...bySupplier].map(([label, value]) => ({ label, value: round2(value) })),
                9
              ),
              note: 'The line is the share reached by that supplier and every bigger one, so it ends at 100%.',
            },
            {
              /*
               * The ageing chart, split by whether the clock is statutory.
               *
               * An MSME bill past 45 days accrues interest by law. Sitting
               * inside the same bar as everything else it is invisible; as its
               * own segment the band that needs paying first is obvious.
               */
              title: 'What is owed by age, and how much of it is MSME',
              question: 'split',
              format: 'money',
              points: ageing.map((b) => ({ label: b.label, value: b.value })),
              series: [
                {
                  // Amber: an MSME balance past 45 days is the part of this
                  // chart that carries a legal clock rather than a phone call.
                  name: 'MSME supplier',
                  tone: 'warn',
                  values: ageing.map((b) =>
                    round2(
                      rows
                        .filter((r) => r.bucket === b.label && r.isMsme === 'Yes')
                        .reduce((s, r) => s + r.balance, 0)
                    )
                  ),
                },
                {
                  name: 'Everyone else',
                  tone: 'info',
                  values: ageing.map((b) =>
                    round2(
                      rows
                        .filter((r) => r.bucket === b.label && r.isMsme !== 'Yes')
                        .reduce((s, r) => s + r.balance, 0)
                    )
                  ),
                },
              ],
              note: 'An MSME bill past 45 days carries interest by law, whatever the agreed terms said.',
            },
          ] as Panel[]
        ).filter((p) => p.points.length > 0),
        insights,
        caveats: [
          'As on today unless "As on" is set; as on a past day, payments and notes made after it are not counted yet, and bills paid since show what was owed then.',
          'Cancelled bills are excluded, and so is anything already paid in full. A bill paid more than it came to after a note shows below nothing, as owed to us; so does a posted note with no bill behind it.',
          'Purchase bills only. Old bills from the old books are listed under Purchase → Supplier Payments; Accounts → Outstanding shows the whole picture from the ledger, including money paid on account through Accounts.',
          'A bill with no due date is aged from its bill date, so it reads as due now rather than as not yet due.',
          'Outstanding is net of posted debit and credit notes. One that has been raised and not posted has not come off — the Purchase Adjustment Report lists those, and they are what turns a payment here into an overpayment.',
        ],
      },
    }
  },
}
